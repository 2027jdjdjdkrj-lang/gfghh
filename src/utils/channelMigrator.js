import {
  AttachmentBuilder,
  ChannelType,
  EmbedBuilder,
  PermissionsBitField,
} from 'discord.js';
import { logger } from './logger.js';

// إعدادات نقل الصور بين الرومات
const REQUIRED_ROLE_ID = '1414751141706731691';
const DEFAULT_SOURCE_ID = '1438625938630770851';
const DEFAULT_TARGET_ID = '1583880652128788722';

const MOD = '<:moderator:1519524179396005908>';
const DELAY_MS = 900;
const CAPTION_TIMEZONE = 'Africa/Algiers';

let running = false;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const MEDIA_EXT = /\.(png|jpe?g|gif|webp|avif|mp4|mov|webm)$/i;

function say(message, text) {
  return message.channel
    .send({ content: `${MOD} ${text}`, allowedMentions: { parse: [] } })
    .catch(() => null);
}

function hasRequiredRoleOrHigher(member, guild) {
  if (!member || !guild) return false;

  if (
    member.id === guild.ownerId ||
    member.permissions.has(PermissionsBitField.Flags.Administrator)
  ) {
    return true;
  }

  const requiredRole = guild.roles.cache.get(REQUIRED_ROLE_ID);
  if (!requiredRole) return member.roles.cache.has(REQUIRED_ROLE_ID);

  return member.roles.highest.position >= requiredRole.position;
}

// يجلب جميع رسائل الروم، ثم يعيدها من الأقدم إلى الأحدث.
async function fetchAllMessages(channel) {
  const all = [];
  let before;

  while (true) {
    const batch = await channel.messages.fetch({
      limit: 100,
      ...(before ? { before } : {}),
    });

    if (batch.size === 0) break;

    all.push(...batch.values());
    before = batch.last().id;

    if (batch.size < 100) break;
  }

  return all.reverse();
}

function extractItems(msg) {
  const items = [];

  for (const attachment of msg.attachments.values()) {
    const isMedia =
      attachment.contentType?.startsWith('image/') ||
      attachment.contentType?.startsWith('video/') ||
      MEDIA_EXT.test(attachment.name || '');

    if (isMedia) {
      items.push({
        type: 'file',
        url: attachment.url,
        name: attachment.name || 'archive-file',
      });
    }
  }

  // روابط GIF والصور المضمّنة التي لا تأتي كمرفقات مباشرة.
  if (items.length === 0) {
    const links = new Set();

    for (const embed of msg.embeds) {
      if (embed.type === 'gifv' && embed.url) links.add(embed.url);
      if (embed.image?.url) links.add(embed.image.url);
      if (embed.video?.url) links.add(embed.video.url);
    }

    for (const url of links) {
      items.push({ type: 'link', url });
    }
  }

  return items;
}

function makeMarker(sourceMessageId, itemIndex) {
  return `dz-archive:${sourceMessageId}:${itemIndex}`;
}

function captionFor(msg) {
  const authorName =
    msg.member?.displayName ||
    msg.author?.globalName ||
    msg.author?.username ||
    'عضو';

  const date = msg.createdAt.toLocaleDateString('en-GB', {
    timeZone: CAPTION_TIMEZONE,
  });

  return `من أرشيف الصور • ${authorName} • ${date}`;
}

// يجمع العلامات الموجودة في الروم الجديد لمنع إعادة نشر نفس العنصر.
async function fetchExistingMarkers(channel) {
  const markers = new Set();
  const messages = await fetchAllMessages(channel);

  for (const msg of messages) {
    for (const embed of msg.embeds) {
      const footer = embed.footer?.text || '';
      if (footer.startsWith('dz-archive:')) markers.add(footer);
    }
  }

  return markers;
}

async function repost(target, sourceMessage, item, itemIndex) {
  const marker = makeMarker(sourceMessage.id, itemIndex);
  const caption = captionFor(sourceMessage);

  const embed = new EmbedBuilder()
    .setColor(0x2b2d31)
    .setDescription(caption)
    .setFooter({ text: marker });

  const payload = {
    embeds: [embed],
    allowedMentions: { parse: [] },
  };

  if (item.type === 'file') {
    const safeName = (item.name || 'archive-file').replace(/[^\w.\-]/g, '_');
    payload.files = [
      new AttachmentBuilder(item.url, { name: safeName }),
    ];

    if (/\.(png|jpe?g|gif|webp|avif)$/i.test(safeName)) {
      embed.setImage(`attachment://${safeName}`);
    }
  } else {
    payload.content = item.url;
  }

  await target.send(payload);
}

async function migrateImages(message, sourceId, targetId) {
  if (running) {
    await say(message, '**توجد عملية نقل شغالة الآن. انتظر حتى تنتهي.**');
    return true;
  }

  if (sourceId === targetId) {
    await say(message, '**روم المصدر وروم الهدف متطابقان.**');
    return true;
  }

  const source = await message.guild.channels.fetch(sourceId).catch(() => null);
  const target = await message.guild.channels.fetch(targetId).catch(() => null);

  if (!source || !target) {
    await say(message, '**لم أجد أحد الرومين. تأكد من صحة الآيديات.**');
    return true;
  }

  if (
    ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(source.type)
  ) {
    await say(message, '**روم المصدر يجب أن يكون رومًا كتابيًا عاديًا.**');
    return true;
  }

  if (
    ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(target.type)
  ) {
    await say(message, '**روم الهدف يجب أن يكون رومًا كتابيًا عاديًا.**');
    return true;
  }

  const botMember = message.guild.members.me;
  const sourcePermissions = source.permissionsFor(botMember);
  const targetPermissions = target.permissionsFor(botMember);

  const canReadSource =
    sourcePermissions?.has(PermissionsBitField.Flags.ViewChannel) &&
    sourcePermissions?.has(PermissionsBitField.Flags.ReadMessageHistory);

  const canPostTarget =
    targetPermissions?.has(PermissionsBitField.Flags.ViewChannel) &&
    targetPermissions?.has(PermissionsBitField.Flags.SendMessages) &&
    targetPermissions?.has(PermissionsBitField.Flags.AttachFiles) &&
    targetPermissions?.has(PermissionsBitField.Flags.EmbedLinks);

  if (!canReadSource) {
    await say(message, '**أحتاج View Channel وRead Message History في الروم القديم.**');
    return true;
  }

  if (!canPostTarget) {
    await say(message, '**أحتاج View Channel وSend Messages وAttach Files وEmbed Links في الروم الجديد.**');
    return true;
  }

  running = true;
  let status = null;

  try {
    status = await say(message, `**جاري قراءة الصور من <#${source.id}>...**`);

    const [sourceMessages, existingMarkers] = await Promise.all([
      fetchAllMessages(source),
      fetchExistingMarkers(target),
    ]);

    const work = [];

    for (const sourceMessage of sourceMessages) {
      const items = extractItems(sourceMessage);

      items.forEach((item, index) => {
        work.push({
          sourceMessage,
          item,
          index,
          marker: makeMarker(sourceMessage.id, index),
        });
      });
    }

    if (work.length === 0) {
      await status?.edit({
        content: `${MOD} **لم أجد صورًا أو GIF أو فيديوهات في <#${source.id}>.**`,
      }).catch(() => {});
      return true;
    }

    let done = 0;
    let duplicates = 0;
    let failed = 0;

    for (const entry of work) {
      if (existingMarkers.has(entry.marker)) {
        duplicates++;
        continue;
      }

      try {
        await repost(
          target,
          entry.sourceMessage,
          entry.item,
          entry.index,
        );
        done++;
        existingMarkers.add(entry.marker);
      } catch (error) {
        failed++;
        logger.error('Channel migrator: failed to repost an item:', error);
      }

      const processed = done + duplicates + failed;

      if (processed % 20 === 0) {
        await status?.edit({
          content: `${MOD} **جاري النقل... ${processed} / ${work.length}**`,
        }).catch(() => {});
      }

      await sleep(DELAY_MS);
    }

    const summary =
      `${MOD} **انتهى نقل الأرشيف من <#${source.id}> إلى <#${target.id}>**\n` +
      `**تم نقل:** ${done}\n` +
      `**تم تخطيها لأنها موجودة مسبقًا:** ${duplicates}\n` +
      `**تعذّر نقلها:** ${failed}\n` +
      '**الرسائل والصور الأصلية لم تُحذف.**\n' +
      '**تم النشر باسم البوت مع توضيح صاحب الصورة الأصلي.**';

    await status?.edit({
      content: summary,
      allowedMentions: { parse: [] },
    }).catch(() => {});

    return true;
  } catch (error) {
    logger.error('Channel migrator failed:', error);
    await status?.edit({
      content: `${MOD} **حدث خطأ أثناء النقل. راجع سجل أخطاء البوت والصلاحيات.**`,
    }).catch(() => {});
    return true;
  } finally {
    running = false;
  }
}

// الأمر:
// نقل                         → يستخدم الرومين الافتراضيين.
// نقل #الروم_القديم #الروم_الجديد → يحدد الرومين يدويًا.
export async function handleMigrateCommand(message) {
  try {
    const first = message.content.trim().split(/\s+/)[0];
    if (first !== 'نقل') return false;

    if (!hasRequiredRoleOrHigher(message.member, message.guild)) {
      await say(message, '**ليس لديك صلاحية استخدام أمر نقل الأرشيف.**');
      return true;
    }

    const ids = [...message.content.matchAll(/\d{17,20}/g)].map(match => match[0]);

    let sourceId;
    let targetId;

    if (ids.length === 0) {
      sourceId = DEFAULT_SOURCE_ID;
      targetId = DEFAULT_TARGET_ID;
    } else if (ids.length >= 2) {
      [sourceId, targetId] = ids;
    } else {
      await say(
        message,
        '**طريقة الاستخدام:**\n' +
          '`نقل` لاستخدام الرومين الافتراضيين.\n' +
          '`نقل #الروم_القديم #الروم_الجديد` لتحديد رومين آخرين.',
      );
      return true;
    }

    await migrateImages(message, sourceId, targetId);
    return true;
  } catch (error) {
    logger.error('Error handling migrate command:', error);
    await say(message, '**حدث خطأ أثناء تنفيذ أمر النقل.**');
    return true;
  }
}
