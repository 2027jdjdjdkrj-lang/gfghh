import { EmbedBuilder } from 'discord.js';

const RLM = '\u200F';

export function formatDiscordRtlText(text) {
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return '';

      // العنوان الرئيسي
      if (trimmed.startsWith('# ')) {
        const cleanTitle = trimmed
          .replace(/^#\s*\*\*/, '')
          .replace(/\*\*\s*$/, '')
          .trim();
        return `${RLM}__${cleanTitle}__`;
      }

      // العناوين الفرعية
      if (trimmed.startsWith('### ')) {
        const cleanHeading = trimmed
          .replace(/^###\s*\*\*/, '')
          .replace(/\*\*\s*$/, '')
          .trim();
        return `\n${RLM}**${cleanHeading}**`;
      }

      // عناصر القائمة الفرعية بعلامة الصح
      if (/^-\s*✔️\s*/.test(trimmed)) {
        const item = trimmed.replace(/^-\s*✔️\s*/, '').trim();
        return `${RLM} ✔️ ${item}`;
      }

      // عناصر القائمة العادية
      if (/^-\s+/.test(trimmed)) {
        const item = trimmed.replace(/^-\s+/, '').trim();
        return `${RLM}• ${item}`;
      }

      // الأسطر التي تبدأ بـ ❌ أو ✔️
      if (/^(❌|✔️)\s*/.test(trimmed)) {
        return `${RLM}${trimmed}`;
      }

      // باقي الأسطر العادية
      return `${RLM}${trimmed}`;
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function handleEmbedCommand(message) {
  const raw = message.content.trim();
  if (!raw.startsWith('تصميم')) return false;

  const rest = raw.slice('تصميم'.length).trim();
  if (!rest) {
    await message.reply('اكتب هكذا: `تصميم العنوان | النص`').catch(() => {});
    return true;
  }

  const [first, ...others] = rest.split('|');
  const hasTitle = others.length > 0;
  const title = hasTitle ? first.trim() : null;
  const description = (hasTitle ? others.join('|') : first).trim();

  if (!description) {
    await message.reply('❌ اكتب نصًا بعد `|`').catch(() => {});
    return true;
  }

  const formattedDescription = formatDiscordRtlText(description);

  const embed = new EmbedBuilder()
    .setColor(0x1e1f22)
    .setDescription(formattedDescription.slice(0, 4096));

  if (title) {
    embed.setTitle(`${RLM}${title.slice(0, 250)}`);
  }

  const image = message.attachments.find((a) => a.contentType?.startsWith('image/'));
  if (image) embed.setImage(image.url);

  await message.channel.send({ embeds: [embed] }).catch(() => {});
  await message.delete().catch(() => {});
  return true;
}
