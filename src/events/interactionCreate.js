import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
} from 'discord.js';
import { logger } from '../utils/logger.js';
import { buildVoteRow, toggleVote } from '../utils/suggestionVotes.js';

const SUG_MOD = '<:moderator:1519524179396005908>';
const SUG_MESSAGES = {
  up: {
    added: `${SUG_MOD} **تم تسجيل تصويتك بالموافقة على الاقتراح**`,
    removed: `${SUG_MOD} **تم إلغاء تصويتك بالموافقة على الاقتراح**`,
  },
  down: {
    added: `${SUG_MOD} **تم تسجيل تصويتك برفض الاقتراح**`,
    removed: `${SUG_MOD} **تم إلغاء تصويتك برفض الاقتراح**`,
  },
};

const OFFER_INFO_EMOJI = '<:Gemini_Generated_Image_vzqcwfvzq:1495078839322280137>';
const OFFER_DELETE_EMOJI = '<:Gemini_Generated_Image_csza3lcsz:1495076791302357123>';
const randomColor = () => Math.floor(Math.random() * 0xffffff);

export async function ensureFallbackReply(interaction, content = '❌ حدث خطأ أثناء تنفيذ التفاعل.') {
  if (!interaction || typeof interaction.reply !== 'function') return;
  if (interaction.replied || interaction.deferred) return;
  await interaction.reply({ content, flags: MessageFlags.Ephemeral }).catch(() => {});
}

export async function handleSuggestionVote(interaction) {
  try {
    const type = interaction.customId === 'sug_up' ? 'up' : 'down';
    const result = toggleVote(interaction.message.id, interaction.user.id, type);

    await interaction.update({ components: [buildVoteRow(result.up, result.down)] });
    await interaction.followUp({
      content: SUG_MESSAGES[type][result.action],
      flags: MessageFlags.Ephemeral,
    });
    return true;
  } catch (error) {
    logger.error('Error handling suggestion vote:', error);
    await ensureFallbackReply(interaction, '❌ تعذر تسجيل التصويت.');
    return true;
  }
}

export async function handleOfferButtons(interaction) {
  const [action, ownerId, dividerId] = interaction.customId.split(':');

  if (action === 'offer_info') {
    const member = await interaction.guild?.members.fetch(ownerId).catch(() => null);
    const user = member?.user || await interaction.client.users.fetch(ownerId).catch(() => null);

    const createdAt = user?.createdAt || new Date();
    const ageDays = Math.max(0, Math.floor((Date.now() - createdAt.getTime()) / (1000 * 60 * 60 * 24)));
    const ageMonths = Math.floor(ageDays / 30);

    const rolesList = member
      ? member.roles.cache
          .filter((r) => r.id !== interaction.guild.id)
          .sort((a, b) => b.position - a.position)
          .map((r) => r.name)
          .join(' . ') || 'None'
      : 'None';

    const infoEmbed = new EmbedBuilder()
      .setColor(randomColor())
      .setTitle(`${OFFER_INFO_EMOJI} **Offer Information**`)
      .addFields(
        { name: 'User', value: `<@${ownerId}>` },
        { name: 'Tag', value: `\`${user?.username || ownerId}\`` },
        { name: 'Account Age', value: `${ageDays} days (${ageMonths} months)` },
        { name: 'Roles', value: rolesList.slice(0, 1024) },
      )
      .setTimestamp();

    const profileRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setLabel('Owner Profile')
        .setEmoji(OFFER_INFO_EMOJI)
        .setStyle(ButtonStyle.Link)
        .setURL(`https://discord.com/users/${ownerId}`),
    );

    await interaction.reply({
      embeds: [infoEmbed],
      components: [profileRow],
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  if (action === 'offer_delete') {
    const canDelete =
      interaction.user.id === ownerId ||
      interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages);

    if (!canDelete) {
      await interaction.reply({
        content: `${OFFER_DELETE_EMOJI} You do not have permission to delete this offer.`,
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    await interaction.message.delete().catch(() => {});
    if (dividerId) {
      await interaction.channel?.messages.delete(dividerId).catch(() => {});
    }
    await interaction.reply({
      content: `${OFFER_DELETE_EMOJI} Offer deleted successfully.`,
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  return false;
}
