import { MessageFlags } from 'discord.js';

// ---------- Config ----------
export const env = Bun.env;
export const REQUIRED = [
  'DISCORD_TOKEN', 'CLIENT_ID', 'GUILD_ID', 'VERIFIED_ROLE_ID',
  'START_HERE_CHANNEL_ID', 'TICKET_CATEGORY_ID', 'ONBOARDING_CALL_URL',
];
export const missing = REQUIRED.filter((k) => !env[k]);
if (missing.length) {
  console.error(`[config] Miss Glow can't start yet. Missing variables: ${missing.join(', ')}`);
  process.exit(1);
}

export const config = {
  token: env.DISCORD_TOKEN,
  clientId: env.CLIENT_ID,
  guildId: env.GUILD_ID,
  verifiedRoleId: env.VERIFIED_ROLE_ID,
  startHereChannelId: env.START_HERE_CHANNEL_ID,
  ticketCategoryId: env.TICKET_CATEGORY_ID,
  onboardingCallUrl: 'https://discord.com/events/1560417574964170783/1579623296838803666',
  staffRoleId: env.STAFF_ROLE_ID || null,
  logChannelId: env.LOG_CHANNEL_ID || null,
  ticketDeleteMinutes: Number(env.TICKET_DELETE_MINUTES || 15),
  colors: { mocha: 0x8b5e56, mauve: 0xd4a5b4 },
  // Shown wherever we ask for a phone number
  privacyText: "Your info stays with the Glow Team 🔒 No mass texts, ever. We'll only reach out personally when an opportunity fits you.",
};

export const EPHEMERAL = MessageFlags.Ephemeral;
export const OOPS = 'Something went wrong on my end. Our team will help you shortly 💕';
