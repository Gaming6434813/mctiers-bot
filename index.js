require("dotenv").config();
const { 
  Client, 
  GatewayIntentBits, 
  EmbedBuilder, 
  ActionRowBuilder, 
  ButtonBuilder, 
  ButtonStyle, 
  SlashCommandBuilder, 
  REST, 
  Routes, 
  ChannelType, 
  PermissionsBitField 
} = require("discord.js");

const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers] });

const MAX_QUEUE = 20;
let queue = [], activeTesters = [], queueMessage = null, staffPanelMessage = null,
    pulledBy = {}, testChannels = {}, lastSessionTime = null, lastDMFirstUser = null;

const TEST_CATEGORY_ID = "1476031983481131008";
const STAFF_PANEL_CHANNEL_ID = "1477382285354467479";
const RANK_ROLES = ["LT5","HT5","LT4","HT4","LT3","HT3","LT2","HT2","LT1","HT1"];

// ===== Commands =====
const commands = [
  new SlashCommandBuilder().setName("queuepanel").setDescription("Send queue panel"),
  new SlashCommandBuilder().setName("jointester").setDescription("Join active testers"),
  new SlashCommandBuilder().setName("leave").setDescription("Leave the queue"),
  new SlashCommandBuilder().setName("result").setDescription("Post test result")
    .addUserOption(o => o.setName("user").setDescription("User tested").setRequired(true))
    .addStringOption(o => o.setName("ign").setDescription("Minecraft IGN").setRequired(true))
    .addStringOption(o => o.setName("region").setDescription("Region").setRequired(true))
    .addStringOption(o => o.setName("tier").setDescription("Rank Earned").setRequired(true))
    .addStringOption(o => o.setName("tier_before").setDescription("Previous Rank").setRequired(false))
].map(c => c.toJSON());

// ===== Register Commands =====
async function registerCommands() {
  const r = new REST({ version: "10" }).setToken(process.env.TOKEN);
  await r.put(Routes.applicationGuildCommands(process.env.CLIENT_ID, process.env.GUILD_ID), { body: commands });
}

// ===== Update Queue Embed =====
async function updateQueueEmbed() {
  if (!queueMessage) return;

  try {
    await queueMessage.edit({
      embeds: [new EmbedBuilder()
        .setTitle("🧪 Tester Queue")
        .setColor("Green")
        .setDescription(
          `**Queue (${queue.length}/${MAX_QUEUE})**\n` +
          (queue.length ? queue.map((u, i) => `${i + 1}. <@${u}>`).join("\n") : "Empty") +
          `\n\n**Active Testers:**\n` +
          (activeTesters.length ? activeTesters.map(id => `<@${id}>`).join("\n") : "None")
        )
      ]
    });
  } catch (err) {
    console.log("Queue update failed:", err.message);
  }

  // DM first user once
  if (queue.length > 0) {
    const firstUserId = queue[0];
    if (firstUserId !== lastDMFirstUser) {
      try {
        const guild = queueMessage.guild;
        const member = await guild.members.fetch(firstUserId);
        const tierRole = member.roles.cache.find(r => RANK_ROLES.includes(r.name));
        const currentTier = tierRole ? tierRole.name : "Unknown";
        const region = "NA";

        const embed = new EmbedBuilder()
          .setTitle("🎉 You're First in Queue!")
          .setColor("Purple")
          .addFields(
            { name: "Queue Status", value: "Active", inline: true },
            { name: "Position", value: "#1", inline: true },
            { name: "Region", value: region, inline: true },
            { name: "Current Tier", value: currentTier, inline: true }
          )
          .setFooter({ text: "MC Tiers Queue Notification" })
          .setTimestamp();

        await member.send({ embeds: [embed] });
        lastDMFirstUser = firstUserId;
      } catch (err) {
        console.log("Failed to DM first user:", err.message);
      }
    }
  } else lastDMFirstUser = null;
}

// ===== Interaction Handler =====
client.on("interactionCreate", async i => {

  // ===== BUTTONS =====
  if (i.isButton()) {
    if (i.customId === "join_queue") {
      if (queue.includes(i.user.id)) return i.reply({ content: "Already in queue.", ephemeral: true });
      if (queue.length >= MAX_QUEUE) return i.reply({ content: "Queue full.", ephemeral: true });
      queue.push(i.user.id);
      await i.reply({ content: "✅ Joined queue.", ephemeral: true });
      updateQueueEmbed();
    }

    if (i.customId === "pull_next") {
      if (!activeTesters.includes(i.user.id)) return i.reply({ content: "❌ Only active testers can pull.", ephemeral: true });
      if (queue.length === 0) return i.reply({ content: "Queue empty.", ephemeral: true });

      const next = queue.shift();
      pulledBy[next] = i.user.id;
      const member = await i.guild.members.fetch(next);
      const channel = await i.guild.channels.create({
        name: `test-${member.user.username.toLowerCase()}`,
        type: ChannelType.GuildText,
        parent: TEST_CATEGORY_ID,
        permissionOverwrites: [
          { id: i.guild.id, deny: [PermissionsBitField.Flags.ViewChannel] },
          { id: next, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages] },
          { id: i.user.id, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages] }
        ]
      });

      testChannels[next] = channel.id;
      await channel.send(`🎯 <@${next}> you are up!\nTester: <@${i.user.id}>`);
      await i.reply({ content: `✅ Test channel created: ${channel}`, ephemeral: true });
      updateQueueEmbed();
    }

    if (i.customId === "close_queue") {
      const member = await i.guild.members.fetch(i.user.id);
      const hasRole = member.roles.cache.some(r => r.name === "Voluntary Tester");
      const isActiveTester = activeTesters.includes(i.user.id);
      const hasPermission = member.permissions.has(PermissionsBitField.Flags.ManageChannels);

      if (!hasRole || !isActiveTester || !hasPermission) {
        return i.reply({ content: "❌ You must be an active Voluntary Tester with Manage Channels permission to close the queue.", ephemeral: true });
      }

      lastSessionTime = new Date();
      queue = []; activeTesters = []; pulledBy = {}; testChannels = {}; lastDMFirstUser = null;

      const closedEmbed = new EmbedBuilder()
        .setTitle("No Testers Online")
        .setColor("Red")
        .setDescription(
          "No testers for your region are available at this time.\nYou will be pinged when a tester is available.\nCheck back later!"
        );

      await queueMessage.edit({ content: null, embeds: [closedEmbed], components: [] });
      if (staffPanelMessage) { try { await staffPanelMessage.delete(); } catch(e) {} staffPanelMessage = null; }
      return i.reply({ content: "✅ Queue securely closed.", ephemeral: true });
    }
  }

  // ===== SLASH COMMANDS =====
  if (!i.isChatInputCommand()) return;

  const member = await i.guild.members.fetch(i.user.id);
  const allowedRole = member.roles.cache.find(r => r.name === "Voluntary Tester");

  if (["queuepanel","jointester","leave","result"].includes(i.commandName) && !allowedRole) {
    return i.reply({ content: "❌ You need the Voluntary Tester role to use this command.", ephemeral: true });
  }

  // ===== QUEUE PANEL =====
  if (i.commandName === "queuepanel") {
    await i.deferReply({ ephemeral: true });

    if (queueMessage) { try { await queueMessage.delete(); } catch(e) {} }
    if (staffPanelMessage) { try { await staffPanelMessage.delete(); } catch(e) {} }

    if (!activeTesters.includes(i.user.id)) activeTesters.push(i.user.id);

    const embed = new EmbedBuilder()
      .setTitle("🧪 Tester Queue")
      .setColor("Green")
      .setDescription("Initializing queue...");

    const publicRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("join_queue").setLabel("Join Queue").setStyle(ButtonStyle.Primary)
    );

    queueMessage = await i.channel.send({
      content: "@here",
      embeds: [embed],
      components: [publicRow],
      allowedMentions: { parse: ["everyone"] }
    });

    const staffChannel = i.guild.channels.cache.get(STAFF_PANEL_CHANNEL_ID);
    if (staffChannel) {
      const staffRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId("pull_next").setLabel("Pull Next").setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId("close_queue").setLabel("Close Queue").setStyle(ButtonStyle.Danger)
      );
      staffPanelMessage = await staffChannel.send({
        embeds:[new EmbedBuilder().setTitle("🛠 Queue Controls").setColor("Blue").setDescription("Staff control panel for queue management.")],
        components:[staffRow]
      });
    }

    await i.editReply({ content: "✅ Queue panel posted.", ephemeral: true });
    updateQueueEmbed();
  }

  // ===== JOIN / LEAVE =====
  if (i.commandName === "jointester") {
    await i.deferReply({ ephemeral: true });
    if (activeTesters.includes(i.user.id)) return i.editReply({ content: "You are already an active tester." });
    activeTesters.push(i.user.id);
    await i.editReply({ content: "✅ You are now an active tester." });
    updateQueueEmbed();
  }

  if (i.commandName === "leave") {
    await i.deferReply({ ephemeral: true });
    const wasInQueue = queue.includes(i.user.id) || activeTesters.includes(i.user.id);
    queue = queue.filter(id => id !== i.user.id);
    activeTesters = activeTesters.filter(id => id !== i.user.id);
    await i.editReply({ content: wasInQueue ? "✅ Removed from queue/testers." : "❌ Not in queue." });
    updateQueueEmbed();
  }

  // ===== RESULT =====
  if (i.commandName === "result") {
    const user = i.options.getUser("user");
    const ign = i.options.getString("ign");
    const region = i.options.getString("region");
    const tier = i.options.getString("tier");
    const tierBefore = i.options.getString("tier_before") || "Unknown";

    await i.deferReply({ ephemeral: true });

    const embed = new EmbedBuilder()
      .setTitle(`${user.username} results 🏆`)
      .setColor("Gold")
      .addFields(
        { name: "User", value: `<@${user.id}>`, inline: true },
        { name: "Tester", value: `<@${i.user.id}>`, inline: true },
        { name: "Region", value: region, inline: true },
        { name: "Previous Rank", value: tierBefore, inline: true },
        { name: "Rank Earned", value: tier, inline: true }
      ); // Removed Date field

    const webhook = await i.channel.createWebhook({
      name: "MC Tiers Results",
      avatar: i.client.user.displayAvatarURL({ format: "png" })
    });

    await webhook.send({ embeds: [embed] });
    await webhook.delete();

    const testChannelId = testChannels[user.id];
    if (testChannelId) {
      const channel = i.guild.channels.cache.get(testChannelId);
      if(channel) try { await channel.delete("Test completed"); } catch(e){console.log(e);}
      delete testChannels[user.id];
    }

    delete pulledBy[user.id];
    queue = queue.filter(id => id !== user.id);
    activeTesters = activeTesters.filter(id => id !== user.id);
    updateQueueEmbed();

    const guildMember = await i.guild.members.fetch(user.id);
    const previousRoles = guildMember.roles.cache.filter(r => RANK_ROLES.includes(r.name));
    await guildMember.roles.remove(previousRoles);
    const newRole = i.guild.roles.cache.find(r => r.name === tier);
    if(newRole) await guildMember.roles.add(newRole);

    await i.editReply({ content: `✅ Result posted for <@${user.id}>`, ephemeral: true });
  }
});

client.once("clientReady", async () => {
  console.log(`Logged in as ${client.user.tag}`);
  registerCommands();
});

client.login(process.env.TOKEN);