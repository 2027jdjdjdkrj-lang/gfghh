import { Events, MessageFlags } from 'discord.js';
import { logger } from '../utils/logger.js';
import { buildVoteRow, toggleVote } from '../utils/suggestionVotes.js';

const MOD = '<:1231027924551860297:1585017686000275628>';

const MESSAGES = {
  up: {
    added: `${MOD} **تم تسجيل تصويتك بالموافقة على الاقتراح**`,
    removed: `${MOD} **تم إلغاء تصويتك بالموافقة على الاقتراح**`,
  },
  down: {
    added: `${MOD} **تم تسجيل تصويتك برفض الاقتراح**`,
    removed: `${MOD} **تم إلغاء تصويتك برفض الاقتراح**`,
  },
};

export default {
  name: Events.InteractionCreate,
  async execute(interaction) {
    try {
      if (!interaction.isButton()) return;
      if (interaction.customId !== 'sug_up' && interaction.customId !== 'sug_down') return;

      const type = interaction.customId === 'sug_up' ? 'up' : 'down';
      const result = toggleVote(interaction.message.id, interaction.user.id, type);

      // تحديث العدادات على الأزرار
      await interaction.update({ components: [buildVoteRow(result.up, result.down)] });

      // رسالة لا يراها إلا الشخص الذي صوّت
      await interaction.followUp({
        content: MESSAGES[type][result.action],
        flags: MessageFlags.Ephemeral,
      });
    } catch (error) {
      logger.error('Error handling suggestion vote:', error);
    }
  },
};
