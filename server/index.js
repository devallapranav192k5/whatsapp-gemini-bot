const express = require("express");
const bodyParser = require("body-parser");
const { GoogleGenerativeAI } = require("@google/generative-ai");

const app = express();
app.use(bodyParser.urlencoded({ extended: false }));
app.use(bodyParser.json());

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

// 🧠 The Memory Bank: A Map to hold conversation history for different phone numbers
const memoryBank = new Map();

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

  // Initialize memory for this specific phone number if it doesn't exist yet
  if (!memoryBank.has(fromNumber)) {
    memoryBank.set(fromNumber, []);
  }

  // Retrieve this user's history and add their latest message
  const userHistory = memoryBank.get(fromNumber);
  userHistory.push(`Client: ${incomingMsg}`);

  // Keep only the last 10 messages so the AI context window stays fast and clean
  if (userHistory.length > 10) {
    userHistory.shift();
  }

  // Flatten the array into a readable script for the AI
  const conversationContext = userHistory.join("\n");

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

  let attempts = 0;
  let success = false;
  let botResponse = "System temporarily busy.";

  while (attempts < 3 && !success) {
    attempts++;
    try {
      const model = genAI.getGenerativeModel({
        model: "gemini-2.5-flash",
        systemInstruction: systemInstruction,
      });

      const result = await model.generateContent(incomingMsg);
      const rawText = result.response.text();

      const cleanJson = cleanJsonString(rawText);
      const parsedData = JSON.parse(cleanJson);

      console.log("🧠 Current Extracted State:");
      console.dir(parsedData.structuredData, { depth: null });

      botResponse = parsedData.whatsappReply;

      // Save the bot's outgoing reply to the memory bank so it remembers what it said
      userHistory.push(`Dispatcher: ${botResponse}`);
      success = true;
    } catch (error) {
      console.error(`⚠️ Attempt ${attempts} failed:`, error.message);
      if (attempts >= 3) {
        botResponse =
          "We are experiencing high volume, but your message is logged.";
      }
    }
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
  console.log(`🚀 Memory Dispatch Engine live on port ${PORT}`);
});
