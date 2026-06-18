const express = require("express");
const bodyParser = require("body-parser");
const { GoogleGenerativeAI } = require("@google/generative-ai");

const app = express();
app.use(bodyParser.urlencoded({ extended: false }));
app.use(bodyParser.json());

// Initialize Gemini (Corrected Class Name)
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

// Helper to clean up Gemini's markdown output if it wraps JSON
function cleanJsonString(str) {
  return str
    .replace(/```json/g, "")
    .replace(/```/g, "")
    .trim();
}

app.post("/webhook", async (req, res) => {
  const incomingMsg = req.body.Body || "";
  const fromNumber = req.body.From || "";

  console.log(`\n📥 Dispatch request from ${fromNumber}: "${incomingMsg}"`);

  // System Prompt forcing Gemini to act as a structured data extractor
  const systemInstruction = `
    You are an advanced AI Dispatch Coordinator. Your job is to analyze incoming text messages from clients or field workers and extract structured information.

    You must always respond in a valid JSON format containing exactly two keys:
    1. "whatsappReply": A concise, reassuring, and professional reply (under 3 sentences) to send back to the user confirming their request has been logged.
    2. "structuredData": An object containing the extracted details from the user's message. Use null for fields that cannot be found.
       - "clientName": Name of the person messaging.
       - "issueType": Category (e.g., Plumbing, Electrical, HVAC, Delivery, Emergency).
       - "urgency": Critical, High, Medium, or Low.
       - "location": Any addresses, room numbers, or landmarks mentioned.
       - "details": A short summary of the specific problem.
  `;

  let attempts = 0;
  let success = false;
  let botResponse = "System temporarily busy. Your request has been queued.";

  while (attempts < 3 && !success) {
    attempts++;
    try {
      const model = genAI.getGenerativeModel({
        model: "gemini-2.5-flash",
        systemInstruction: systemInstruction,
      });

      const result = await model.generateContent(incomingMsg);
      const rawText = result.response.text();

      // Parse the JSON output from Gemini
      const cleanJson = cleanJsonString(rawText);
      const parsedData = JSON.parse(cleanJson);

      // Log the extracted backend data to your server console
      console.log("🧠 Successfully Extracted Data:");
      console.dir(parsedData.structuredData, { depth: null });

      // Extract the user reply text
      botResponse = parsedData.whatsappReply;
      success = true;
    } catch (error) {
      console.error(`⚠️ Attempt ${attempts} failed:`, error.message);
      if (attempts >= 3) {
        botResponse =
          "We are currently experiencing high volume, but your message has been logged.";
      }
    }
  }

  // Send the TwiML response back to Twilio to route to WhatsApp
  const twiml = `<?xml version="1.0" encoding="UTF-8"?>
  <Response>
      <Message>${botResponse}</Message>
  </Response>`;

  res.type("text/xml");
  res.send(twiml);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`🚀 Dispatch Engine live on port ${PORT}`);
});
