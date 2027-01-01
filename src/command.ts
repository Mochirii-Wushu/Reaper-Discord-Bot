import { SlashCommandBuilder } from "discord.js";

export const submitCommand = new SlashCommandBuilder()
  .setName("submit")
  .setDescription("Submit an image to the Mōchirīī gallery moderation queue.")
  .addAttachmentOption((option) =>
    option
      .setName("image")
      .setDescription("JPEG, PNG, or WebP image up to 8 MiB.")
      .setRequired(true),
  )
  .addStringOption((option) =>
    option
      .setName("title")
      .setDescription("Optional gallery title.")
      .setRequired(false)
      .setMaxLength(80),
  )
  .addStringOption((option) =>
    option
      .setName("subtitle")
      .setDescription("Optional gallery subtitle.")
      .setRequired(false)
      .setMaxLength(300),
  )
  .addBooleanOption((option) =>
    option
      .setName("share_to_instagram")
      .setDescription("Allow Mōchirīī to share this image on our official Instagram if approved.")
      .setRequired(false),
  );

export const commandData = [submitCommand.toJSON()];
