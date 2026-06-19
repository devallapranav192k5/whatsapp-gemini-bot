const express = require("express");
const bodyParser = require("body-parser");
const { GoogleGenerativeAI } = require("@google/generative-ai");
const mongoose = require("mongoose");
const path = require("path");

const app = express();
app.use(bodyParser.urlencoded({ extended: false }));
app.use(bodyParser.json());

// 🖥️ COMMAND CENTER DASHBOARD SETUP
// Ensure Express looks in the root 'views' folder
app.set("views", path.join(__dirname, "../views"));
app.set("view engine", "ejs");

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

// 🗄️ MONGODB SETUP
mongoose
  .connect(process.env.MONGO_URI)
  .then(() => console.log("🟢 MongoDB Atlas Connected Successfully!"))
  .catch((err) => console.error("🔴 MongoDB Connection Error:", err));

const userSchema = new mongoose.Schema({
  phoneNumber: String,
  role: { type: String, default: "Client" },
  history: [String],
  createdAt: { type: Date, default: Date.now },
});
const User = mongoose.model("User", userSchema);

const ticketSchema = new mongoose.Schema({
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
// 📲 TWILIO WHATSAPP WEBHOOK
// ---------------------------------------------------------
app.post("/webhook", async (req, res) => {
  const incomingMsg = req.body.Body || "";
  const fromNumber = req.body.From || "";

  console.log(`\n📥 Message from ${fromNumber}: "${incomingMsg}"`);

  let user = await User.findOne({ phoneNumber: fromNumber });
  if (!user) {
    user = new User({ phoneNumber: fromNumber, history: [] });
  }

  user.history.push(`Client: ${incomingMsg}`);
  if (user.history.length > 10) user.history.shift();

  const conversationContext = user.history.join("\n");

  // The "Goldmine" Prompt Update for HVAC/Plumbing
  const systemInstruction = `
    You are Sarah, the Senior Triage Manager for an Emergency Plumbing and HVAC dispatch service. 
    Your tone is calm, authoritative, and highly empathetic. Keep sentences short and punchy.

    Recent conversation history:
    ${conversationContext}

    Analyze the LATEST message.
    Directive 1: Identify the exact physical issue.
    Directive 2: Provide an immediate safety/mitigation instruction (e.g., turn off the main water valve or breaker switch).
    Directive 3: Extract clientName and location.
    Directive 4: Qualify the lead by confirming our $149 emergency night-dispatch fee to filter out cheap leads.

    You must respond in a valid JSON format containing exactly two keys:
    1. "whatsappReply": Your conversational, helpful reply to the user.
    2. "structuredData": Extracted details. Update these fields continually:
       - "clientName": Name of the person.
       - "issueType": Category (Plumbing, HVAC, etc.).
       - "urgency": Critical, High, Medium, or Low.
       - "location": Address or room.
       - "details": Summary of the problem.
  `;

  let botResponse = "System temporarily busy.";

  try {
    const model = genAI.getGenerativeModel({
      model: "gemini-2.5-flash",
      systemInstruction: systemInstruction,
    });

    const result = await model.generateContent(incomingMsg);
    const parsedData = JSON.parse(cleanJsonString(result.response.text()));

    botResponse = parsedData.whatsappReply;

    if (parsedData.structuredData && parsedData.structuredData.issueType) {
      // Find existing open ticket or create a new one to prevent duplicates
      let ticket = await Ticket.findOne({
        phoneNumber: fromNumber,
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
          phoneNumber: fromNumber,
          clientName: parsedData.structuredData.clientName,
          issueType: parsedData.structuredData.issueType,
          urgency: parsedData.structuredData.urgency,
          location: parsedData.structuredData.location,
          details: parsedData.structuredData.details,
        });
        await newTicket.save();
        console.log("🎫 New Dispatch Ticket saved to MongoDB!");
      }
    }

    user.history.push(`Dispatcher: ${botResponse}`);
    await user.save();
  } catch (error) {
    console.error(`⚠️ AI Processing Error:`, error.message);
    botResponse =
      "We are currently experiencing high volume, but your message is logged.";
  }

  const twiml = `<?xml version="1.0" encoding="UTF-8"?>
  <Response>
      <Message>${botResponse}</Message>
  </Response>`;

  res.type("text/xml");
  res.send(twiml);
});

// ---------------------------------------------------------
// 🖥️ COMMAND CENTER DASHBOARD ROUTES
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
  console.log(`🚀 Final Production Engine live on port ${PORT}`);
});
