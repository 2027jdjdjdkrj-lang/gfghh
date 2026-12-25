import { AttachmentBuilder, ChannelType, PermissionsBitField } from 'discord.js';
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

async function handleSuggestionVote(interaction) {
  try {
    const type = interaction.customId === 'sug_up' ? 'up' : 'down';
    const result = toggleVote(interaction.message.id, interaction.user.id, type);

    // تحديث العدادات على الأزرار
    await interaction.update({ components: [buildVoteRow(result.up, result.down)] });

    // رسالة لا يراها إلا الشخص الذي صوّت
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

// لون عشوائي لكل عرض
const randomColor = () => Math.floor(Math.random() * 0xffffff);

const TICKET_BUTTON_EMOJI = '<:Gemini_Generated_Image_csza3lcsz:1495076546539684121>';
const OFFER_INFO_EMOJI = '<:Gemini_Generated_Image_vzqcwfvzq:1495078839322280137>';
const OFFER_DELETE_EMOJI = '<:Gemini_Generated_Image_csza3lcsz:1495076791302357123>';

// الخط الفاصل: يقطع بين الرول والكتابة، وبين الكتابة والأزرار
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
    ...context
  };
}

export async function handleOffer(message) {
  try {
    const rawText = message.content.trim();
    if (!rawText && message.attachments.size === 0) return;

    const safeText = rawText ? rawText.slice(0, 3400) : '—';
    const files = [];

    // منشن الرول داخل الإمبد فقط، ثم خط، ثم الكتابة، ثم خط ثاني قبل الأزرار (ولون عشوائي)
    const embed = new EmbedBuilder()
      .setColor(randomColor())
      .setDescription(`<@&${OFFERS_ROLE_ID}>\n${OFFER_DIVIDER_LINE}\n${safeText}\n${OFFER_DIVIDER_LINE}`)
      .setTimestamp();

    const image = message.attachments.find(a => a.contentType?.startsWith('image/'));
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

    // نرسل المنشن مؤقتاً في الـ content عشان التنبيه يوصل لأعضاء الرول،
    // وبعدها نحذفه من الرسالة (تحت) فيبقى المنشن داخل الإمبد فقط
    const offerMsg = await message.channel.send({
      content: `<@&${OFFERS_ROLE_ID}>`,
      embeds: [embed],
      components: [linkRow, actionRow],
      files,
      allowedMentions: { roles: [OFFERS_ROLE_ID] },
    });

    const dividerMsg = await message.channel.send({
      content: DIVIDER_LINE_GIF,
    });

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
    const user = member?.user || await interaction.client.users.fetch(ownerId).catch(() => null);

    const createdAt = user?.createdAt || new Date();
    const ageDays = Math.max(0, Math.floor((Date.now() - createdAt.getTime()) / (1000 * 60 * 60 * 24)));
    const ageMonths = Math.floor(ageDays / 30);

    const rolesList = member
      ? member.roles.cache
          .filter(r => r.id !== interaction.guild.id)
          .sort((a, b) => b.position - a.position)
          .map(r => r.name)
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

export default {
  name: Events.InteractionCreate,
  async execute(interaction, client) {
    // أزرار نظام الاقتراحات (نعالجها أول شي قبل أي شي ثاني)
    if (interaction.isButton() && (interaction.customId === 'sug_up' || interaction.customId === 'sug_down')) {
      return handleSuggestionVote(interaction);
    }

    // نظام الفيدباك (أزرار + نماذج)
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
            logger.info(`Command executed: /${interaction.commandName} by ${interaction.user.tag}`, {
              event: 'interaction.command.received',
              traceId: interactionTraceContext.traceId,
              guildId: interaction.guildId,
              userId: interaction.user?.id,
              command: interaction.commandName
            });

            validateChatInputPayloadOrThrow(interaction, withTraceContext({
              type: 'command_input_validation',
              commandName: interaction.commandName
            }, interactionTraceContext));

            const command = client.commands.get(interaction.commandName);

            if (!command) {
              throw createError(
                `No command matching ${interaction.commandName} was found.`,
                ErrorTypes.CONFIGURATION,
                'Sorry, that command does not exist.',
                withTraceContext({ commandName: interaction.commandName }, interactionTraceContext)
              );
            }

            if (isMaintenanceMode() && !isBotOwner(interaction.user.id)) {
              throw createError(
                'Bot is in maintenance mode',
                ErrorTypes.CONFIGURATION,
                getBotMessage('maintenanceMode'),
                withTraceContext({ commandName: interaction.commandName }, interactionTraceContext)
              );
            }

            if (!isCommandCategoryEnabled(command.category)) {
              throw createError(
                `Feature disabled for category ${command.category}`,
                ErrorTypes.CONFIGURATION,
                getBotMessage('commandDisabled'),
                withTraceContext({ commandName: interaction.commandName, category: command.category }, interactionTraceContext)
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
                  withTraceContext({ commandName: interaction.commandName, remainingSec }, interactionTraceContext)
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
                  cooldownMaxAttempts: abuseProtection.policy?.maxAttempts
                }, interactionTraceContext)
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
                  withTraceContext({ commandName: accessKey, guildId: interaction.guild.id }, interactionTraceContext)
                );
              }
            }

            const permissionAllowed = await enforceDefaultCommandPermissions(interaction, command, {
              source: 'interactionCreate',
              guildConfig,
            });
            if (!permissionAllowed) {
              return;
            }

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
            } catch (error) {
              logger.error('Error handling command autocomplete:', {
                error: error.message,
                guildId: interaction.guildId,
                commandName: interaction.commandName,
              });
              await interaction.respond([]).catch(() => {});
            }
            return;
          }

          const focusedOption = interaction.options.getFocused(true);

          if (interaction.commandName === 'apply' && focusedOption.name === 'application') {
            try {
              const { getApplicationRoles } = await import('../utils/database.js');
              const roles = await getApplicationRoles(client, interaction.guildId);
              const roleName = interaction.options.getString('application', false);

              const filtered = roles.filter(role =>
                role.enabled !== false &&
                role.name.toLowerCase().startsWith(roleName?.toLowerCase() || '')
              );

              await interaction.respond(
                filtered.slice(0, 25).map(role => ({
                  name: `${role.name}${role.enabled === false ? ' (disabled)' : ''}`,
                  value: role.name
                }))
              );
            } catch (error) {
              logger.error('Error handling autocomplete:', {
                error: error.message,
                guildId: interaction.guildId,
                commandName: interaction.commandName
              });
              await interaction.respond([]);
            }
          } else if (interaction.commandName === 'app-admin' && focusedOption.name === 'application') {
            try {
              const { getApplicationRoles } = await import('../utils/database.js');
              const roles = await getApplicationRoles(client, interaction.guildId);
              const appName = interaction.options.getString('application', false);

              const filtered = roles.filter(role =>
                role.name.toLowerCase().startsWith(appName?.toLowerCase() || '')
              );

              await interaction.respond(
                filtered.slice(0, 25).map(role => ({
                  name: `${role.name}${role.enabled === false ? ' (disabled)' : ''}`,
                  value: role.name
                }))
              );
            } catch (error) {
              logger.error('Error handling app-admin autocomplete:', {
                error: error.message,
                guildId: interaction.guildId,
                commandName: interaction.commandName
              });
              await interaction.respond([]);
            }
          } else if (interaction.commandName === 'reactroles' && focusedOption.name === 'panel') {
            try {
              const { getAllReactionRoleMessages, deleteReactionRoleMessage } = await import('../services/reactionRoleService.js');
              const guildId = interaction.guildId;
              const guild = interaction.guild;

              let panels = await getAllReactionRoleMessages(client, guildId);

              if (!panels || panels.length === 0) {
                await interaction.respond([]);
                return;
              }

              const validPanels = [];
              for (const panel of panels) {
                if (!panel.messageId || !panel.channelId) {
                  continue;
                }

                const channel = guild.channels.cache.get(panel.channelId);
                if (!channel) {
                  await deleteReactionRoleMessage(client, guildId, panel.messageId).catch(() => {});
                  continue;
                }

                const msg = await channel.messages.fetch(panel.messageId).catch(() => null);
                if (!msg) {
                  await deleteReactionRoleMessage(client, guildId, panel.messageId).catch(() => {});
                  continue;
                }
                validPanels.push(panel);
              }

              if (validPanels.length === 0) {
                await interaction.respond([]);
                return;
              }

              const choices = await Promise.all(
                validPanels.slice(0, 25).map(async panel => {
                  try {
                    const channel = guild.channels.cache.get(panel.channelId);
                    if (!channel) return null;

                    const msg = await channel.messages.fetch(panel.messageId).catch(() => null);
                    if (!msg) return null;

                    const title = msg?.embeds?.[0]?.title ?? 'Untitled Panel';
                    const channelName = channel?.name ?? 'unknown';

                    return {
                      name: `${title} (${channelName})`.substring(0, 100),
                      value: panel.messageId
                    };
                  } catch (e) {
                    return null;
                  }
                })
              );

              const validChoices = choices.filter(c => c !== null);
              await interaction.respond(validChoices);
            } catch (error) {
              logger.error('Error handling reactroles autocomplete:', {
                error: error.message,
                guildId: interaction.guildId,
                commandName: interaction.commandName
              });
              await interaction.respond([]);
            }
          }
        } else if (interaction.isButton()) {
          if (
            interaction.customId.startsWith('offer_info:') ||
            interaction.customId.startsWith('offer_delete:')
          ) {
            try {
              await handleOfferButtons(interaction);
            } catch (error) {
              await handleInteractionError(interaction, error, withTraceContext({
                type: 'button',
                customId: interaction.customId,
                handler: 'offers'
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
              try {
                await button.execute(interaction, client, [listId]);
              } catch (error) {
                await handleInteractionError(interaction, error, withTraceContext({
                  type: 'button',
                  customId: interaction.customId,
                  handler: 'todo'
                }, interactionTraceContext));
              }
            } else {
              throw createError(
                `No button handler found for ${buttonType}`,
                ErrorTypes.CONFIGURATION,
                'This button is not available.',
                withTraceContext({ buttonType }, interactionTraceContext)
              );
            }
            return;
          }

          const [customId, ...args] = interaction.customId.split(':');
          const button = client.buttons.get(customId);

          if (!button) {
            if (!interaction.customId.includes(':') || isCollectorManagedComponent(customId)) {
              return;
            }

            throw createError(
              `No button handler found for ${customId}`,
              ErrorTypes.CONFIGURATION,
              'This button is not available.',
              withTraceContext({ customId }, interactionTraceContext)
            );
          }

          try {
            await button.execute(interaction, client, args);
          } catch (error) {
            await handleInteractionError(interaction, error, withTraceContext({
              type: 'button',
              customId: interaction.customId,
              handler: 'general'
            }, interactionTraceContext));
          }
        } else if (interaction.isStringSelectMenu()) {
          const [customId, ...args] = interaction.customId.split(':');
          const selectMenu = client.selectMenus.get(customId);

          if (!selectMenu) {
            if (!interaction.customId.includes(':') || isCollectorManagedComponent(customId)) {
              return;
            }

            throw createError(
              `No select menu handler found for ${customId}`,
              ErrorTypes.CONFIGURATION,
              'This select menu is not available.',
              withTraceContext({ customId }, interactionTraceContext)
            );
          }

          try {
            await selectMenu.execute(interaction, client, args);
          } catch (error) {
            await handleInteractionError(interaction, error, withTraceContext({
              type: 'select_menu',
              customId: interaction.customId
            }, interactionTraceContext));
          }
        } else if (interaction.isModalSubmit()) {
          if (interaction.customId.startsWith('app_modal_')) {
            try {
              await handleApplicationModal(interaction);
            } catch (error) {
              await handleInteractionError(interaction, error, withTraceContext({
                type: 'modal',
                customId: interaction.customId,
                handler: 'application'
              }, interactionTraceContext));
            }
            return;
          }

          if (
            interaction.customId.startsWith('app_review_')
            || interaction.customId.startsWith('jtc_')
            || interaction.customId.startsWith('config_wizard_modal:')
            || interaction.customId.startsWith('log_dash_channel_modal:')
            || interaction.customId.startsWith('log_dash_filter_modal:')
          ) {
            logger.debug(`Skipping modal handler lookup for inline-awaited modal: ${interaction.customId}`, {
              event: 'interaction.modal.inline_skipped',
              traceId: interactionTraceContext.traceId
            });
            return;
          }

          const [customId, ...args] = interaction.customId.split(':');
          const modal = client.modals.get(customId);

          if (!modal) {
            if (!interaction.customId.includes(':')) {

              return;
            }

            throw createError(
              `No modal handler found for ${customId}`,
              ErrorTypes.CONFIGURATION,
              'This form is not available.',
              withTraceContext({ customId }, interactionTraceContext)
            );
          }

          try {
            await modal.execute(interaction, client, args);
          } catch (error) {
            await handleInteractionError(interaction, error, withTraceContext({
              type: 'modal',
              customId: interaction.customId,
              handler: 'general'
            }, interactionTraceContext));
          }
        }
      } catch (error) {
        logger.error('Unhandled error in interactionCreate:', {
          event: 'interaction.unhandled_error',
          errorCode: ErrorCodes.INTERACTION_UNHANDLED,
          error,
          traceId: interactionTraceContext.traceId,
          interactionId: interaction.id,
          guildId: interaction.guildId,
          userId: interaction.user?.id
        });

        try {
          await handleInteractionError(interaction, error, withTraceContext({
            type: 'interaction',
            commandName: interaction.commandName,
            customId: interaction.customId,
            source: 'interactionCreate.unhandled'
          }, interactionTraceContext));
        } catch (replyError) {
          logger.error('Failed to send fallback error response:', {
            event: 'interaction.error_response_failed',
            errorCode: ErrorCodes.INTERACTION_RESPONSE_FAILED,
            error: replyError,
            traceId: interactionTraceContext.traceId
          });
        }
      }
    });
  }
};
