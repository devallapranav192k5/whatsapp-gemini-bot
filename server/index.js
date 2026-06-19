const express = require("express");
const bodyParser = require("body-parser");
const { GoogleGenerativeAI } = require("@google/generative-ai");
const mongoose = require("mongoose");
const path = require("path");

const app = express();
app.use(bodyParser.urlencoded({ extended: false }));
app.use(bodyParser.json());

// 🖥️ COMMAND CENTER DASHBOARD SETUP
app.set("views", path.join(__dirname, "../views"));
app.set("view engine", "ejs");

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

// 🗄️ MONGODB SETUP
mongoose
  .connect(process.env.MONGO_URI)
  .then(() => console.log("🟢 MongoDB Atlas Connected Successfully!"))
  .catch((err) => console.error("🔴 MongoDB Connection Error:", err));

// =========================================================
// 🗄️ SAAS MULTI-TENANT DATABASE SCHEMAS (PHASE 1)
// =========================================================

// 1. The Organization (Your paying client)
const organizationSchema = new mongoose.Schema({
  businessName: { type: String, required: true },
  twilioNumber: { type: String, required: true, unique: true },
  dispatchFee: { type: String, default: "$149" },
  ownerEmail: { type: String, required: true },
  createdAt: { type: Date, default: Date.now },
});
const Organization = mongoose.model("Organization", organizationSchema);

// 2. The User (The customer texting)
const userSchema = new mongoose.Schema({
  organizationId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Organization",
    required: true,
  },
  phoneNumber: String,
  history: [String],
  createdAt: { type: Date, default: Date.now },
});
// Prevents data bleeding between companies
userSchema.index({ organizationId: 1, phoneNumber: 1 }, { unique: true });
const User = mongoose.model("User", userSchema);

// 3. The Ticket
const ticketSchema = new mongoose.Schema({
  organizationId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Organization",
    required: true,
  },
  phoneNumber: String,
  clientName: String,
  issueType: String,
  urgency: String,
  location: String,
  details: String,
  status: { type: String, default: "Open" },
  createdAt: { type: Date, default: Date.now },
});
const Ticket = mongoose.model("Ticket", ticketSchema);

function cleanJsonString(str) {
  return str
    .replace(/```json/g, "")
    .replace(/```/g, "")
    .trim();
}

// ---------------------------------------------------------
// 🛠️ TEMPORARY SETUP ROUTE (Creates your first Client)
// ---------------------------------------------------------
app.get("/setup", async (req, res) => {
  try {
    // Replace this string with YOUR exact Twilio Sandbox WhatsApp number
    // Format is usually: 'whatsapp:+14155238886'
    const myTwilioNumber = "whatsapp:+14155238886";

    let org = await Organization.findOne({ twilioNumber: myTwilioNumber });
    if (!org) {
      org = new Organization({
        businessName: "Pranav's Premium Plumbing",
        twilioNumber: myTwilioNumber,
        dispatchFee: "$149",
        ownerEmail: "admin@pranavplumbing.com",
      });
      await org.save();
      return res.send(
        `✅ Success! Setup complete. Organization "${org.businessName}" created and bound to ${myTwilioNumber}. You can now text the bot.`,
      );
    }
    res.send(`Already setup! Organization "${org.businessName}" is active.`);
  } catch (error) {
    res.status(500).send("Setup error: " + error.message);
  }
});

// ---------------------------------------------------------
// 📲 MULTI-TENANT TWILIO WEBHOOK
// ---------------------------------------------------------
app.post("/webhook", async (req, res) => {
  const incomingMsg = req.body.Body || "";
  const customerNumber = req.body.From || "";
  const twilioNumber = req.body.To || "";

  console.log(
    `\n📥 Message from ${customerNumber} to ${twilioNumber}: "${incomingMsg}"`,
  );

  try {
    // 1. TENANT ROUTING
    const org = await Organization.findOne({ twilioNumber: twilioNumber });

    if (!org) {
      console.error(
        `🚨 ALERT: Unregistered Twilio Number used: ${twilioNumber}`,
      );
      return res
        .type("text/xml")
        .send("<Response><Message>Service unavailable.</Message></Response>");
    }

    // 2. FIND OR CREATE USER (Locked to Organization)
    let user = await User.findOne({
      organizationId: org._id,
      phoneNumber: customerNumber,
    });
    if (!user) {
      user = new User({
        organizationId: org._id,
        phoneNumber: customerNumber,
        history: [],
      });
    }

    user.history.push(`Client: ${incomingMsg}`);
    if (user.history.length > 10) user.history.shift();
    const conversationContext = user.history.join("\n");

    // 3. DYNAMIC SYSTEM INSTRUCTION
    const systemInstruction = `
      You are Sarah, the Senior Triage Manager for ${org.businessName}, an Emergency Plumbing and HVAC dispatch service. 
      Your tone is calm, authoritative, and highly empathetic. Keep sentences short and punchy.

      Recent conversation history:
      ${conversationContext}

      Analyze the LATEST message.
      Directive 1: Identify the exact physical issue.
      Directive 2: Provide an immediate safety/mitigation instruction.
      Directive 3: Extract clientName and location.
      Directive 4: Qualify the lead by confirming our ${org.dispatchFee} emergency dispatch fee.

      You must respond in a valid JSON format containing exactly two keys:
      1. "whatsappReply": Your conversational reply.
      2. "structuredData": Extracted details:
         - "clientName"
         - "issueType"
         - "urgency"
         - "location"
         - "details"
    `;

    const model = genAI.getGenerativeModel({
      model: "gemini-2.5-flash",
      systemInstruction,
    });
    const result = await model.generateContent(incomingMsg);
    const parsedData = JSON.parse(cleanJsonString(result.response.text()));

    const botResponse = parsedData.whatsappReply;

    // 4. SAVE TICKET (Locked to Organization)
    if (parsedData.structuredData && parsedData.structuredData.issueType) {
      let ticket = await Ticket.findOne({
        organizationId: org._id,
        phoneNumber: customerNumber,
        status: "Open",
      });
      if (ticket) {
        ticket.clientName =
          parsedData.structuredData.clientName || ticket.clientName;
        ticket.issueType =
          parsedData.structuredData.issueType || ticket.issueType;
        ticket.urgency = parsedData.structuredData.urgency || ticket.urgency;
        ticket.location = parsedData.structuredData.location || ticket.location;
        ticket.details = parsedData.structuredData.details || ticket.details;
        await ticket.save();
      } else {
        const newTicket = new Ticket({
          organizationId: org._id,
          phoneNumber: customerNumber,
          clientName: parsedData.structuredData.clientName,
          issueType: parsedData.structuredData.issueType,
          urgency: parsedData.structuredData.urgency,
          location: parsedData.structuredData.location,
          details: parsedData.structuredData.details,
        });
        await newTicket.save();
        console.log(`🎫 New Ticket saved for Tenant: ${org.businessName}`);
      }
    }

    user.history.push(`Dispatcher: ${botResponse}`);
    await user.save();

    res
      .type("text/xml")
      .send(
        `<?xml version="1.0" encoding="UTF-8"?><Response><Message>${botResponse}</Message></Response>`,
      );
  } catch (error) {
    console.error(`⚠️ AI Processing Error:`, error.message);
    res
      .type("text/xml")
      .send(
        "<Response><Message>We are experiencing high volume, but your message is logged.</Message></Response>",
      );
  }
});

// ---------------------------------------------------------
// 🖥️ COMMAND CENTER ROUTES
// ---------------------------------------------------------
app.get("/dashboard", async (req, res) => {
  try {
    const tickets = await Ticket.find().sort({ createdAt: -1 });
    res.render("dashboard", { tickets: tickets });
  } catch (error) {
    res.status(500).send("Error loading dashboard");
  }
});

app.post("/api/dispatch/:id", async (req, res) => {
  try {
    const updatedTicket = await Ticket.findByIdAndUpdate(
      req.params.id,
      { status: "Dispatched" },
      { new: true },
    );
    res.json({ success: true, ticket: updatedTicket });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

app.post("/api/resolve/:id", async (req, res) => {
  try {
    await Ticket.findByIdAndUpdate(req.params.id, { status: "Resolved" });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`🚀 Multi-Tenant Engine live on port ${PORT}`);
});
