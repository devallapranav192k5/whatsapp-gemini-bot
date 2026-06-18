const express = require("express");
const bodyParser = require("body-parser");
const { GoogleGenerativeAI } = require("@google/generative-ai");
const mongoose = require("mongoose");

const app = express();
app.use(bodyParser.urlencoded({ extended: false }));
app.use(bodyParser.json());

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

// ---------------------------------------------------------
// 🗄️ MONGODB SETUP
// ---------------------------------------------------------
mongoose
  .connect(process.env.MONGO_URI)
  .then(() => console.log("🟢 MongoDB Atlas Connected Successfully!"))
  .catch((err) => console.error("🔴 MongoDB Connection Error:", err));

// 1. User Profile Schema (Remembers Clients permanently)
const userSchema = new mongoose.Schema({
  phoneNumber: String,
  role: { type: String, default: "Client" }, // Easily update to 'Subscriber' or 'Buyer' later
  history: [String], // Permanent conversation memory
  createdAt: { type: Date, default: Date.now },
});
const User = mongoose.model("User", userSchema);

// 2. Dispatch Ticket Schema (Saves the JSON data)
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
// ---------------------------------------------------------

function cleanJsonString(str) {
  return str
    .replace(/```json/g, "")
    .replace(/```/g, "")
    .trim();
}

app.post("/webhook", async (req, res) => {
  const incomingMsg = req.body.Body || "";
  const fromNumber = req.body.From || "";

  console.log(`\n📥 Message from ${fromNumber}: "${incomingMsg}"`);

  // 1. FIND OR CREATE USER IN DATABASE
  let user = await User.findOne({ phoneNumber: fromNumber });
  if (!user) {
    user = new User({ phoneNumber: fromNumber, history: [] });
    console.log(`👤 New user profile created for ${fromNumber}`);
  }

  // 2. UPDATE MEMORY
  user.history.push(`Client: ${incomingMsg}`);
  if (user.history.length > 10) user.history.shift(); // Keep context window clean

  const conversationContext = user.history.join("\n");

  const systemInstruction = `
    You are an advanced AI Dispatch Coordinator. 

    Here is the recent conversation history with this client:
    ${conversationContext}

    Analyze the LATEST message in the context of the history above. 
    You must respond in a valid JSON format containing exactly two keys:
    1. "whatsappReply": A conversational, helpful reply back to the user addressing their latest message.
    2. "structuredData": The extracted details from the user's situation. Continually update these fields if new information is provided.
       - "clientName": Name of the person.
       - "issueType": Category (Plumbing, Electrical, etc.).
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

    // 3. SAVE TICKET TO MONGODB IF DATA EXISTS
    if (parsedData.structuredData && parsedData.structuredData.issueType) {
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

    // 4. SAVE BOT REPLY TO DB HISTORY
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

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`🚀 Final Production Engine live on port ${PORT}`);
});
