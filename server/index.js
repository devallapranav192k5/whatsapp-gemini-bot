require("dotenv").config();
const express = require("express");
const bodyParser = require("body-parser");
const twilio = require("twilio");
const { GoogleGenerativeAI } = require("@google/generative-ai");

const app = express();

app.use(bodyParser.urlencoded({ extended: false }));

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

app.get("/", (req, res) => {
  res.send("🚀 $0 AI Dispatch Bot Server is Online!");
});

app.post("/webhook", async (req, res) => {
  const incomingMessage = req.body.Body;
  const senderNumber = req.body.From;
  const twiml = new twilio.twiml.MessagingResponse();

  console.log(`\n📥 Incoming text from ${senderNumber}: "${incomingMessage}"`);

  try {
    const model = genAI.getGenerativeModel({ model: "gemini-2.5-flash" });
    const prompt = `You are a smart dispatch assistant. Respond to this message in 3 sentences or less: "${incomingMessage}"`;

    let aiResponse = "";
    let attempts = 3; // The bot will try 3 times before giving up

    // Auto-Retry Loop for Google Server Crashes
    while (attempts > 0) {
      try {
        console.log(`🧠 Processing via Gemini... (Attempt ${4 - attempts}/3)`);
        const result = await model.generateContent(prompt);
        aiResponse = result.response.text();
        break; // Success! Break out of the loop.
      } catch (err) {
        if (err.status === 503 && attempts > 1) {
          console.log(
            `⚠️ Google is currently overloaded (503). Retrying in 2 seconds...`,
          );
          await new Promise((resolve) => setTimeout(resolve, 2000)); // Wait 2 seconds
          attempts--;
        } else {
          throw err; // If it's not a 503, or we are out of tries, throw the error
        }
      }
    }

    console.log(`🤖 Gemini says: "${aiResponse}"`);

    twiml.message(aiResponse);
    res.type("text/xml");
    res.send(twiml.toString());
  } catch (error) {
    console.error("❌ AI Core Error:", error.message);
    twiml.message("System overload. Please try sending your message again.");
    res.type("text/xml");
    res.send(twiml.toString());
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`🚀 Server running on port ${PORT} - Ready for Twilio Webhooks!`);
});
