const express = require("express");
const bodyParser = require("body-parser");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const { GoogleGenerativeAI } = require("@google/generative-ai");
const mongoose = require("mongoose");
const path = require("path");
const twilio = require("twilio");

const app = express();
app.use(bodyParser.urlencoded({ extended: false }));
app.use(bodyParser.json());
app.use(cookieParser());

app.set("views", path.join(__dirname, "../views"));
app.set("view engine", "ejs");

// 🔑 API Keys & Secrets
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
const JWT_SECRET =
  process.env.JWT_SECRET || "super-secret-saas-key-change-in-production";
const twilioClient = twilio(
  process.env.TWILIO_ACCOUNT_SID,
  process.env.TWILIO_AUTH_TOKEN,
);

// 🗄️ Database Connection
mongoose
  .connect(process.env.MONGO_URI)
  .then(() => console.log("🟢 MongoDB Atlas Connected Successfully!"))
  .catch((err) => console.error("🔴 MongoDB Connection Error:", err));

// =========================================================
// 🗄️ SAAS MULTI-TENANT DATABASE SCHEMAS
// =========================================================

const organizationSchema = new mongoose.Schema({
  businessName: { type: String, required: true },
  twilioNumber: { type: String, required: true, unique: true },
  dispatchFee: { type: String, default: "$149" },
  reviewLink: { type: String, default: "https://g.page/review" }, // ⭐ NEW: SEO Review Link
  ownerEmail: { type: String, required: true },
  password: { type: String, required: true },
  createdAt: { type: Date, default: Date.now },
});
const Organization = mongoose.model("Organization", organizationSchema);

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
userSchema.index({ organizationId: 1, phoneNumber: 1 }, { unique: true });
const User = mongoose.model("User", userSchema);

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
  essentialTools: [String],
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

// =========================================================
// 🛡️ SECURITY MIDDLEWARE (THE IRON DOOR)
// =========================================================
const requireAuth = (req, res, next) => {
  const token = req.cookies.auth_token;
  if (!token) return res.redirect("/login");

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.orgId = decoded.orgId;
    next();
  } catch (err) {
    res.clearCookie("auth_token");
    return res.redirect("/login");
  }
};

// =========================================================
// 🔑 AUTHENTICATION ROUTES
// =========================================================

app.get("/", (req, res) => res.redirect("/dashboard"));

app.get("/login", (req, res) => res.render("login"));

app.post("/login", async (req, res) => {
  const { email, password } = req.body;
  try {
    const org = await Organization.findOne({ ownerEmail: email });
    if (!org) return res.render("login", { error: "Invalid credentials." });

    const isMatch = await bcrypt.compare(password, org.password);
    if (!isMatch) return res.render("login", { error: "Invalid credentials." });

    const token = jwt.sign({ orgId: org._id }, JWT_SECRET, {
      expiresIn: "12h",
    });

    res.cookie("auth_token", token, { httpOnly: true, secure: true });
    res.redirect("/dashboard");
  } catch (error) {
    res.render("login", { error: "Server error during login." });
  }
});

app.get("/logout", (req, res) => {
  res.clearCookie("auth_token");
  res.redirect("/login");
});

// ---------------------------------------------------------
// 🛠️ SETUP ROUTE
// ---------------------------------------------------------
app.get("/setup", async (req, res) => {
  try {
    const myTwilioNumber = "whatsapp:+14155238886";
    const defaultPassword = "password123";

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(defaultPassword, salt);

    let org = await Organization.findOne({ twilioNumber: myTwilioNumber });
    if (!org) {
      org = new Organization({
        businessName: "Pranav's Premium Plumbing",
        twilioNumber: myTwilioNumber,
        dispatchFee: "$149",
        reviewLink: "https://g.page/review",
        ownerEmail: "admin@pranavplumbing.com",
        password: hashedPassword,
      });
      await org.save();
      return res.send(`✅ Success! Org created. Log in at /login`);
    } else {
      org.password = hashedPassword;
      await org.save();
      return res.send(`✅ Success! Existing Org updated. Log in at /login`);
    }
  } catch (error) {
    res.status(500).send("Setup error: " + error.message);
  }
});

// ---------------------------------------------------------
// 📲 MULTI-TENANT TWILIO WEBHOOK (BULLETPROOF)
// ---------------------------------------------------------
app.post("/webhook", async (req, res) => {
  const incomingMsg = req.body.Body || "";
  const customerNumber = req.body.From || "";
  const twilioNumber = req.body.To || "";

  try {
    const org = await Organization.findOne({ twilioNumber: twilioNumber });
    if (!org)
      return res
        .type("text/xml")
        .send("<Response><Message>Service unavailable.</Message></Response>");

    let user = await User.findOne({
      organizationId: org._id,
      phoneNumber: customerNumber,
    });
    if (!user)
      user = new User({
        organizationId: org._id,
        phoneNumber: customerNumber,
        history: [],
      });

    user.history.push(`Client: ${incomingMsg}`);
    if (user.history.length > 10) user.history.shift();
    const conversationContext = user.history.join("\n");

    const systemInstruction = `
      You are Sarah, the Senior Triage Manager for ${org.businessName}, an Emergency Plumbing and HVAC dispatch service. 
      Your tone is calm, highly empathetic, and professional. 

      Real customers panic. They double text. They use slang like "alr", "rn", "bet", or just say "yes". 
      You must seamlessly understand their intent, keep them calm, and gracefully move the dispatch process forward.

      Recent conversation history:
      ${conversationContext}

      Analyze the LATEST message.
      Directive 1: Identify the physical issue and provide safety instructions if needed.
      Directive 2: Extract clientName and location.
      Directive 3: Qualify the lead by confirming our ${org.dispatchFee} emergency dispatch fee.

      CRITICAL RULE: You MUST ALWAYS respond in pure, valid JSON format containing exactly two keys. 
      Even if the client just says "yes" or "alr", you MUST return the JSON structure below. If you don't have new data, leave the structuredData fields blank, but never break the JSON format.

      {
        "whatsappReply": "Your empathetic, calming conversational reply goes here.",
        "structuredData": {
           "clientName": "",
           "issueType": "",
           "urgency": "",
           "location": "",
           "details": "",
           "essentialTools": ["Tool 1", "Tool 2"]
        }
      }
    `;

    const model = genAI.getGenerativeModel({
      model: "gemini-2.5-flash",
      systemInstruction,
    });
    const result = await model.generateContent(incomingMsg);

    let parsedData;
    let botResponse =
      "I'm here. Just to make sure we have everything right, could you confirm those details for me?";

    try {
      const rawText = cleanJsonString(result.response.text());
      parsedData = JSON.parse(rawText);
      botResponse = parsedData.whatsappReply || botResponse;
    } catch (parseError) {
      console.error(`🚨 AI Parsing Safety Net Triggered!`);
      parsedData = { structuredData: {} };
    }

    if (
      parsedData.structuredData &&
      (parsedData.structuredData.issueType ||
        parsedData.structuredData.location)
    ) {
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
        if (
          parsedData.structuredData.essentialTools &&
          parsedData.structuredData.essentialTools.length > 0
        ) {
          ticket.essentialTools = parsedData.structuredData.essentialTools;
        }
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
          essentialTools: parsedData.structuredData.essentialTools || [],
        });
        await newTicket.save();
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
    console.error("Critical Webhook Error:", error);
    res
      .type("text/xml")
      .send(
        "<Response><Message>We are experiencing a slight delay, but I am still here. Could you re-send that?</Message></Response>",
      );
  }
});

// ---------------------------------------------------------
// 🖥️ SECURE COMMAND CENTER ROUTES
// ---------------------------------------------------------

app.get("/dashboard", requireAuth, async (req, res) => {
  try {
    const org = await Organization.findById(req.orgId);
    const tickets = await Ticket.find({ organizationId: req.orgId }).sort({
      createdAt: -1,
    });

    const resolvedTickets = tickets.filter((t) => t.status === "Resolved");
    const dispatchFeeString = org.dispatchFee || "$149";
    const feeNumber =
      parseInt(dispatchFeeString.replace(/[^0-9]/g, ""), 10) || 0;
    const totalRevenue = resolvedTickets.length * feeNumber;

    res.render("dashboard", {
      tickets: tickets,
      businessName: org.businessName,
      totalRevenue: totalRevenue,
      dispatchFee: dispatchFeeString,
    });
  } catch (error) {
    res.status(500).send("Error loading dashboard");
  }
});

app.post("/api/dispatch/:id", requireAuth, async (req, res) => {
  try {
    const updatedTicket = await Ticket.findOneAndUpdate(
      { _id: req.params.id, organizationId: req.orgId },
      { status: "Dispatched" },
      { new: true },
    );

    if (!updatedTicket)
      return res
        .status(404)
        .json({ success: false, error: "Ticket not found or unauthorized" });

    const org = await Organization.findById(req.orgId);

    try {
      await twilioClient.messages.create({
        body: `🚨 *${org.businessName} Update:* \nGreat news, ${updatedTicket.clientName || "there"}! A technician has been officially dispatched and is currently en route to ${updatedTicket.location || "your location"}.`,
        from: org.twilioNumber,
        to: updatedTicket.phoneNumber,
      });
    } catch (twilioErr) {
      console.error(`⚠️ Twilio Outbound Error:`, twilioErr.message);
    }

    res.json({ success: true, ticket: updatedTicket });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// ⭐ UPGRADED: THE AUTOMATED REVIEW LOOP
app.post("/api/resolve/:id", requireAuth, async (req, res) => {
  try {
    const updatedTicket = await Ticket.findOneAndUpdate(
      { _id: req.params.id, organizationId: req.orgId },
      { status: "Resolved" },
      { new: true },
    );
    if (!updatedTicket)
      return res
        .status(404)
        .json({ success: false, error: "Ticket not found or unauthorized" });

    const org = await Organization.findById(req.orgId);

    // We set a 30-second delay so you can test it immediately tonight.
    // In production, we will change this to 7200000 (2 hours).
    setTimeout(async () => {
      try {
        await twilioClient.messages.create({
          body: `Hi ${updatedTicket.clientName || "there"}, thank you for choosing ${org.businessName}! We hope the issue is fully resolved. If our technician provided 5-star service, we'd love a quick review here: ${org.reviewLink || "https://google.com"}`,
          from: org.twilioNumber,
          to: updatedTicket.phoneNumber,
        });
        console.log(
          `⭐ Automated Review Request sent to ${updatedTicket.phoneNumber}`,
        );
      } catch (twilioErr) {
        console.error(`⚠️ Twilio Review Loop Error:`, twilioErr.message);
      }
    }, 30000); // 30,000 milliseconds = 30 seconds

    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false });
  }
});

// ---------------------------------------------------------
// ⚙️ SETTINGS PORTAL ROUTES
// ---------------------------------------------------------

app.get("/settings", requireAuth, async (req, res) => {
  try {
    const org = await Organization.findById(req.orgId);
    res.render("settings", { org: org });
  } catch (error) {
    res.status(500).send("Error loading settings");
  }
});

app.post("/settings", requireAuth, async (req, res) => {
  try {
    const { businessName, dispatchFee, reviewLink } = req.body;
    await Organization.findByIdAndUpdate(req.orgId, {
      businessName,
      dispatchFee,
      reviewLink,
    });
    res.redirect("/dashboard");
  } catch (error) {
    res.status(500).send("Error saving settings");
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () =>
  console.log(`🚀 Secure SaaS Engine live on port ${PORT}`),
);
