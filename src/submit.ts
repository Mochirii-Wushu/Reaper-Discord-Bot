import type {
  Attachment,
  ChatInputCommandInteraction,
  Interaction,
} from "discord.js";
import { MessageFlags } from "discord.js";
import {
  type GalleryConfig,
  loadGalleryConfig,
  type ReaperConfig,
} from "./config.js";
import { commandData } from "./command.js";
import { ReaperError } from "./errors.js";
import {
  submitDiscordGalleryImage,
  type DiscordGalleryPayload,
  type SupabaseIngestResponse,
  validateDiscordGalleryPayload,
} from "./supabase.js";

export interface SubmitInput {
  guildId: string | null;
  channelId: string;
  messageId: string;
  discordUserId: string;
  image: Pick<Attachment, "id" | "url" | "contentType" | "size" | "name">;
  title: string | null;
  subtitle: string | null;
  shareToInstagram?: boolean | null;
}

export function submitReplyOptions(content: string): {
  content: string;
  allowedMentions: { parse: [] };
} {
  return { content, allowedMentions: { parse: [] } };
}

export function buildDiscordGalleryPayload(
  input: SubmitInput,
  config: Pick<
    GalleryConfig,
    | "discordGuildId"
    | "discordGalleryChannelId"
    | "discordGalleryAttachmentOrigins"
    | "discordGalleryAuthorizationContext"
  >,
): DiscordGalleryPayload {
  if (input.guildId !== config.discordGuildId) {
    throw new ReaperError("wrong_guild", "Gallery submissions are only available inside the Mōchirīī Discord server.");
  }

  if (input.channelId !== config.discordGalleryChannelId) {
    throw new ReaperError("wrong_channel", "Use the gallery submissions channel for /submit.");
  }

  if (input.shareToInstagram != null && typeof input.shareToInstagram !== "boolean") {
    throw new ReaperError("invalid_gallery_payload", "Choose whether to allow Instagram sharing.");
  }

  const payload = {
    guildId: input.guildId,
    channelId: input.channelId,
    messageId: input.messageId,
    attachmentId: input.image.id,
    discordUserId: input.discordUserId,
    attachmentUrl: input.image.url,
    mimeType: input.image.contentType,
    sizeBytes: input.image.size,
    originalFilename: input.image.name,
    title: input.title,
    caption: input.subtitle,
    instagramOptIn: input.shareToInstagram === true,
  };
  const validated = validateDiscordGalleryPayload({
    ...payload,
    authorizationContextVersion:
      config.discordGalleryAuthorizationContext.authorizationContextVersion,
    authorizationContextSha256:
      config.discordGalleryAuthorizationContext.authorizationContextSha256,
  }, config);
  if (!validated) {
    throw new ReaperError(
      "invalid_gallery_payload",
      "Attach a contract-valid JPEG, PNG, or WebP image for the gallery submission.",
    );
  }
  return validated;
}

export function formatSubmitResponse(response: SupabaseIngestResponse, instagramOptIn: boolean): string {
  if (!response.ok) {
    return response.message || "That image could not be added to the gallery queue.";
  }

  if (response.duplicate) {
    return "That image was already submitted. Your original sharing choice is unchanged.";
  }

  const consentLine = instagramOptIn
    ? "Instagram sharing is enabled if a moderator approves it for publishing."
    : "Instagram sharing is off for this submission.";

  return `Image submitted to the pending gallery queue. ${consentLine}`;
}

export function inputFromInteraction(interaction: ChatInputCommandInteraction): SubmitInput {
  const names = new Set<string>();
  const image = interaction.options.getAttachment("image", true);
  for (const option of interaction.options.data) {
    const spec = commandData[0].options?.find((item) => item.name === option.name);
    if (!spec || spec.type !== option.type || names.has(option.name) ||
        (option.name === "image" && option.value !== image.id) ||
        (option.name === "share_to_instagram" && typeof option.value !== "boolean")) {
      throw new ReaperError("invalid_gallery_payload", "Check the image and sharing options.");
    }
    names.add(option.name);
  }
  if (!names.has("image")) throw new ReaperError("invalid_gallery_payload", "Attach an image.");
  return {
    guildId: interaction.guildId,
    channelId: interaction.channelId,
    messageId: interaction.id,
    discordUserId: interaction.user.id,
    image,
    title: interaction.options.getString("title"),
    subtitle: interaction.options.getString("subtitle"),
    shareToInstagram: interaction.options.getBoolean("share_to_instagram") ?? false,
  };
}

export async function handleSubmitCommand(
  interaction: ChatInputCommandInteraction,
  config: GalleryConfig,
  submit = submitDiscordGalleryImage,
): Promise<void> {
  if (!config.galleryGatewayRollbackEnabled) {
    throw new ReaperError(
      "gallery_gateway_rollback_disabled",
      "The Gallery Gateway rollback path is disabled.",
    );
  }
  if (!interaction.deferred && !interaction.replied) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  }

  try {
    const member = interaction.member;
    const roles = member?.roles;
    const required = config.discordGalleryRequiredRoleIds;
    if (interaction.applicationId !== config.discordApplicationId || !member || member.pending ||
        interaction.user.bot || !roles || required.length !== 2 || new Set(required).size !== 2 ||
        !required.every((id) => Array.isArray(roles) ? roles.includes(id) : roles.cache.has(id))) {
      throw new ReaperError("missing_gallery_roles", "Refresh Discord verification in your Mōchirīī Account before submitting gallery images.");
    }
    const input = inputFromInteraction(interaction);
    const payload = buildDiscordGalleryPayload(input, config);
    const response = await submit(config, payload);
    await interaction.editReply(
      submitReplyOptions(formatSubmitResponse(response, payload.instagramOptIn)),
    );
  } catch (error) {
    const message = error instanceof ReaperError
      ? error.message
      : "Gallery submission failed before it reached the moderation queue.";
    await interaction.editReply(submitReplyOptions(message));
  }
}

type GalleryGatewayDependencies = {
  loadGalleryConfig?: () => GalleryConfig;
  handleSubmitCommand?: typeof handleSubmitCommand;
  logger?: Pick<Console, "error">;
};

export function createGalleryGatewayInteractionHandler(
  runtimeConfig: ReaperConfig,
  dependencies: GalleryGatewayDependencies = {},
): (interaction: Interaction) => Promise<void> {
  const galleryConfigLoader = dependencies.loadGalleryConfig ||
    (() => loadGalleryConfig());
  const submitHandler = dependencies.handleSubmitCommand ||
    handleSubmitCommand;
  const logger = dependencies.logger || console;
  return async (interaction: Interaction): Promise<void> => {
    if (!interaction.isChatInputCommand()) return;
    if (interaction.commandName !== "submit") return;

    const message = "Mōchirīī gallery submissions are temporarily unavailable.";
    if (!runtimeConfig.galleryGatewayRollbackEnabled) {
      await interaction.reply({
        ...submitReplyOptions(message),
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    try {
      await submitHandler(interaction, galleryConfigLoader());
    } catch {
      logger.error("Reaper Gallery Gateway rollback is unavailable.", {
        error: "GalleryGatewayUnavailable",
      });
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply(submitReplyOptions(message));
      } else {
        await interaction.reply({
          ...submitReplyOptions(message),
          flags: MessageFlags.Ephemeral,
        });
      }
    }
  };
}
