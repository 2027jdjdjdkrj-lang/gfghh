import {
  Events,
  EmbedBuilder,
  AttachmentBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  PermissionFlagsBits,
} from 'discord.js';
import { logger } from '../utils/logger.js';
import { getGuildConfig } from '../services/config/guildConfig.js';
import {
  getBotMessage,
  isBotOwner,
  isCommandCategoryEnabled,
  isMaintenanceMode,
} from '../config/bot.js';
import botConfig from '../config/bot.js';
import { handleApplicationModal } from '../commands/Community/apply.js';
import { handleInteractionError, createError, ErrorTypes, ErrorCodes } from '../utils/errorHandler.js';
import { InteractionHelper } from '../utils/interactionHelper.js';
import { createInteractionTraceContext, runWithTraceContext } from '../utils/logger.js';
import { validateChatInputPayloadOrThrow } from '../utils/commandInputValidation.js';
import { enforceAbuseProtection, formatCooldownDuration } from '../utils/abuseProtection.js';
import { isCommandEnabled } from '../services/commandAccessService.js';
import { resolveSlashAccessKey } from '../utils/messageAdapter.js';
import { isCollectorManagedComponent } from '../utils/collectorComponents.js';
import { ResponseCoordinator } from '../utils/responseCoordinator.js';
import { enforceDefaultCommandPermissions } from '../utils/permissionGuard.js';
import { buildVoteRow, toggleVote } from '../utils/suggestionVotes.js';
import { isFeedbackInteraction, handleFeedbackInteraction } from '../utils/feedbackSystem.js';

// ==========================================
// نظام الاقتراحات: أزرار التصويت
// ==========================================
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

export async function handleSuggestionVote(interaction) {
  try {
    const type = interaction.customId === 'sug_up' ? 'up' : 'down';
    const result = toggleVote(interaction.message.id, interaction.user.id, type);

    await interaction.update({ components: [buildVoteRow(result.up, result.down)] });

    await interaction.followUp({
      content: SUG_MESSAGES[type][result.action],
      flags: MessageFlags.Ephemeral,
    });
  } catch (error) {
    logger.error('Error handling suggestion vote:', error);
  }
}

// ==========================================
// إعدادات نظام العروض (Offers System)
// ==========================================
const OFFERS_ROLE_ID = '1436475409267949678';
const ORDER_CHANNEL_URL = 'https://discord.com/channels/1343103634761715755/1398080880236302407';
const randomColor = () => Math.floor(Math.random() * 0xffffff);

const TICKET_BUTTON_EMOJI = '<:Gemini_Generated_Image_csza3lcsz:1495076546539684121>';
const OFFER_INFO_EMOJI = '<:Gemini_Generated_Image_vzqcwfvzq:1495078839322280137>';
const OFFER_DELETE_EMOJI = '<:Gemini_Generated_Image_csza3lcsz:1495076791302357123>';
const OFFER_DIVIDER_LINE = '────────────────────────';

const DIVIDER_LINE_GIF =
  'https://cdn.discordapp.com/attachments/1391737614926614588/1555914383253708850/standard-1.gif?backend=b2&ex=6b0972b0&is=6b082130&hm=ae902d4ad6dc2d371f1028efb789e64efff59565abf7d5bdd66e6af45fda9d9e&';

const COMMAND_ERROR_SUBTYPES = {
  warn: 'warn_failed',
  kick: 'kick_failed',
  ban: 'ban_failed',
  unban: 'unban_failed',
  timeout: 'timeout_failed',
  untimeout: 'untimeout_failed',
  warnings: 'warnings_view_failed',
  ticket: 'ticket_failed',
  serverstats: 'serverstats_failed',
  gcreate: 'giveaway_failed',
  gend: 'giveaway_failed',
  gdelete: 'giveaway_failed',
  greroll: 'giveaway_failed',
};

function withTraceContext(context = {}, traceContext = {}) {
  return {
    traceId: traceContext.traceId,
    guildId: context.guildId || traceContext.guildId,
    userId: context.userId || traceContext.userId,
    command: context.commandName || traceContext.command,
    ...context,
  };
}

export async function handleOffer(message) {
  try {
    const rawText = message.content.trim();
    if (!rawText && message.attachments.size === 0) return;

    const safeText = rawText ? rawText.slice(0, 3400) : '—';
    const files = [];

    const embed = new EmbedBuilder()
      .setColor(randomColor())
      .setDescription(`<@&${OFFERS_ROLE_ID}>\n${OFFER_DIVIDER_LINE}\n${safeText}\n${OFFER_DIVIDER_LINE}`)
      .setTimestamp();

    const image = message.attachments.find((a) => a.contentType?.startsWith('image/'));
    if (image) {
      const ext = (image.name?.split('.').pop() || 'png').toLowerCase();
      const fileName = `offer.${ext}`;
      files.push(new AttachmentBuilder(image.url, { name: fileName }));
      embed.setImage(`attachment://${fileName}`);
    }

    const linkRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setLabel('Order Now')
        .setEmoji(TICKET_BUTTON_EMOJI)
        .setStyle(ButtonStyle.Link)
        .setURL(ORDER_CHANNEL_URL),
    );

    const actionRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`offer_info:${message.author.id}:${message.createdTimestamp}`)
        .setLabel('Offer Information')
        .setEmoji(OFFER_INFO_EMOJI)
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId(`offer_delete:${message.author.id}`)
        .setLabel('Delete Offer')
        .setEmoji(OFFER_DELETE_EMOJI)
        .setStyle(ButtonStyle.Danger),
    );

    const offerMsg = await message.channel.send({
      content: `<@&${OFFERS_ROLE_ID}>`,
      embeds: [embed],
      components: [linkRow, actionRow],
      files,
      allowedMentions: { roles: [OFFERS_ROLE_ID] },
    });

    const dividerMsg = await message.channel.send({ content: DIVIDER_LINE_GIF });

    const updatedActionRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`offer_info:${message.author.id}:${message.createdTimestamp}`)
        .setLabel('Offer Information')
        .setEmoji(OFFER_INFO_EMOJI)
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId(`offer_delete:${message.author.id}:${dividerMsg.id}`)
        .setLabel('Delete Offer')
        .setEmoji(OFFER_DELETE_EMOJI)
        .setStyle(ButtonStyle.Danger),
    );

    await offerMsg.edit({ content: '', components: [linkRow, updatedActionRow] }).catch(() => {});
    await message.delete().catch(() => {});
  } catch (error) {
    logger.error('Error handling offer:', error);
  }
}

async function handleOfferButtons(interaction) {
  const [action, ownerId, dividerId] = interaction.customId.split(':');

  if (action === 'offer_info') {
    const member = await interaction.guild?.members.fetch(ownerId).catch(() => null);
    const user = member?.user || (await interaction.client.users.fetch(ownerId).catch(() => null));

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

    await interaction.reply({ embeds: [infoEmbed], components: [profileRow], flags: MessageFlags.Ephemeral });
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

export default {
  name: Events.InteractionCreate,
  async execute(interaction, client) {
    if (interaction.isButton() && (interaction.customId === 'sug_up' || interaction.customId === 'sug_down')) {
      return handleSuggestionVote(interaction);
    }

    if (isFeedbackInteraction(interaction)) {
      return handleFeedbackInteraction(interaction);
    }

    const interactionTraceContext = createInteractionTraceContext(interaction);
    interaction.traceContext = interactionTraceContext;
    interaction.traceId = interactionTraceContext.traceId;

    return runWithTraceContext(interactionTraceContext, async () => {
      try {
        InteractionHelper.patchInteractionResponses(interaction);
        ResponseCoordinator.attach(interaction);

        if (interaction.isChatInputCommand()) {
          try {
            validateChatInputPayloadOrThrow(interaction, withTraceContext({
              type: 'command_input_validation',
              commandName: interaction.commandName,
            }, interactionTraceContext));

            const command = client.commands.get(interaction.commandName);
            if (!command) {
              throw createError(
                `No command matching ${interaction.commandName} was found.`,
                ErrorTypes.CONFIGURATION,
                'Sorry, that command does not exist.',
                withTraceContext({ commandName: interaction.commandName }, interactionTraceContext),
              );
            }

            if (isMaintenanceMode() && !isBotOwner(interaction.user.id)) {
              throw createError(
                'Bot is in maintenance mode',
                ErrorTypes.CONFIGURATION,
                getBotMessage('maintenanceMode'),
                withTraceContext({ commandName: interaction.commandName }, interactionTraceContext),
              );
            }

            if (!isCommandCategoryEnabled(command.category)) {
              throw createError(
                `Feature disabled for category ${command.category}`,
                ErrorTypes.CONFIGURATION,
                getBotMessage('commandDisabled'),
                withTraceContext({ commandName: interaction.commandName, category: command.category }, interactionTraceContext),
              );
            }

            const defaultCooldownSec = Number(botConfig.commands?.defaultCooldown) || 0;
            if (defaultCooldownSec > 0 && !isBotOwner(interaction.user.id)) {
              const cooldownKey = `${interaction.user.id}:${interaction.commandName}`;
              const expiresAt = client.cooldowns.get(cooldownKey);

              if (expiresAt && Date.now() < expiresAt) {
                const remainingSec = Math.ceil((expiresAt - Date.now()) / 1000);
                throw createError(
                  `Default command cooldown active for ${interaction.commandName}`,
                  ErrorTypes.RATE_LIMIT,
                  getBotMessage('cooldownActive', { time: `${remainingSec}s` }),
                  withTraceContext({ commandName: interaction.commandName, remainingSec }, interactionTraceContext),
                );
              }

              client.cooldowns.set(cooldownKey, Date.now() + defaultCooldownSec * 1000);
            }

            const abuseProtection = await enforceAbuseProtection(interaction, command, interaction.commandName);
            if (!abuseProtection.allowed) {
              const formattedCooldown = formatCooldownDuration(abuseProtection.remainingMs);
              throw createError(
                `Risky command cooldown active for ${interaction.commandName}`,
                ErrorTypes.RATE_LIMIT,
                `This command is on cooldown. Please wait ${formattedCooldown} before trying again.`,
                withTraceContext({
                  commandName: interaction.commandName,
                  subtype: 'command_cooldown',
                  expected: true,
                  cooldownMs: abuseProtection.remainingMs,
                  cooldownWindowMs: abuseProtection.policy?.windowMs,
                  cooldownMaxAttempts: abuseProtection.policy?.maxAttempts,
                }, interactionTraceContext),
              );
            }

            let guildConfig = null;
            if (interaction.guild) {
              guildConfig = await getGuildConfig(client, interaction.guild.id, interactionTraceContext);
              const accessKey = resolveSlashAccessKey(interaction);
              if (!(await isCommandEnabled(client, interaction.guild.id, accessKey, command.category))) {
                throw createError(
                  `Command ${accessKey} is disabled in this guild`,
                  ErrorTypes.CONFIGURATION,
                  'This command has been disabled for this server.',
                  withTraceContext({ commandName: accessKey, guildId: interaction.guild.id }, interactionTraceContext),
                );
              }
            }

            const permissionAllowed = await enforceDefaultCommandPermissions(interaction, command, {
              source: 'interactionCreate',
              guildConfig,
            });
            if (!permissionAllowed) return;

            await command.execute(interaction, guildConfig, client);
          } catch (error) {
            await handleInteractionError(interaction, error, withTraceContext({
              type: 'command',
              commandName: interaction.commandName,
              subtype: COMMAND_ERROR_SUBTYPES[interaction.commandName] || error?.context?.subtype,
            }, interactionTraceContext));
          }
        } else if (interaction.isAutocomplete()) {
          const autocompleteCommand = client.commands.get(interaction.commandName);
          if (autocompleteCommand?.autocomplete) {
            try {
              await autocompleteCommand.autocomplete(interaction, client);
            } catch {
              await interaction.respond([]).catch(() => {});
            }
            return;
          }
          await interaction.respond([]).catch(() => {});
        } else if (interaction.isButton()) {
          if (interaction.customId.startsWith('offer_info:') || interaction.customId.startsWith('offer_delete:')) {
            try {
              await handleOfferButtons(interaction);
            } catch (error) {
              await handleInteractionError(interaction, error, withTraceContext({
                type: 'button',
                customId: interaction.customId,
                handler: 'offers',
              }, interactionTraceContext));
            }
            return;
          }

          if (interaction.customId.startsWith('shared_todo_')) {
            const parts = interaction.customId.split('_');
            const buttonType = parts.slice(0, 3).join('_');
            const listId = parts[3];
            const button = client.buttons.get(buttonType);
            if (button) {
              await button.execute(interaction, client, [listId]);
            }
            return;
          }

          const [customId, ...args] = interaction.customId.split(':');
          const button = client.buttons.get(customId);
          if (!button) {
            if (!interaction.customId.includes(':') || isCollectorManagedComponent(customId)) return;
            throw createError(`No button handler found for ${customId}`, ErrorTypes.CONFIGURATION, 'This button is not available.');
          }
          await button.execute(interaction, client, args);
        } else if (interaction.isStringSelectMenu()) {
          const [customId, ...args] = interaction.customId.split(':');
          const selectMenu = client.selectMenus.get(customId);
          if (!selectMenu) {
            if (!interaction.customId.includes(':') || isCollectorManagedComponent(customId)) return;
            throw createError(`No select menu handler found for ${customId}`, ErrorTypes.CONFIGURATION, 'This select menu is not available.');
          }
          await selectMenu.execute(interaction, client, args);
        } else if (interaction.isModalSubmit()) {
          if (interaction.customId.startsWith('app_modal_')) {
            await handleApplicationModal(interaction);
            return;
          }
          if (
            interaction.customId.startsWith('app_review_') ||
            interaction.customId.startsWith('jtc_') ||
            interaction.customId.startsWith('config_wizard_modal:') ||
            interaction.customId.startsWith('log_dash_channel_modal:') ||
            interaction.customId.startsWith('log_dash_filter_modal:')
          ) {
            return;
          }
          const [customId, ...args] = interaction.customId.split(':');
          const modal = client.modals.get(customId);
          if (!modal) {
            if (!interaction.customId.includes(':')) return;
            throw createError(`No modal handler found for ${customId}`, ErrorTypes.CONFIGURATION, 'This form is not available.');
          }
          await modal.execute(interaction, client, args);
        }
      } catch (error) {
        logger.error('Unhandled error in interactionCreate:', {
          event: 'interaction.unhandled_error',
          errorCode: ErrorCodes.INTERACTION_UNHANDLED,
          error,
          traceId: interactionTraceContext.traceId,
        });
      }
    });
  },
};
