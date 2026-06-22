const express = require("express");
const bodyParser = require("body-parser");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const { GoogleGenerativeAI } = require("@google/generative-ai");
const mongoose = require("mongoose");
const path = require("path");
const twilio = require("twilio");

// 🛡️ SECURITY & QUEUEING LIBRARIES
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const { Queue, Worker } = require("bullmq");
const Redis = require("ioredis");

const app = express();

// 🛡️ TRUST THE RENDER PROXY (Fixes the X-Forwarded-For Error)
app.set('trust proxy', 1);

// 🛡️ ZERO-TRUST SECURITY MIDDLEWARE
app.use(helmet({
  contentSecurityPolicy: false // Temporarily bypass CSP so Tailwind CDN can paint the UI
}));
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
const MASTER_PASSWORD = process.env.MASTER_PASSWORD || "empire-admin-2026";

// 🗄️ Database Connection
mongoose
    .connect(process.env.MONGO_URI)
    .then(() => console.log("🟢 MongoDB Atlas Connected Successfully!"))
    .catch((err) => console.error("🔴 MongoDB Connection Error:", err));

// 📦 REDIS QUEUE CONNECTION
const redisConnection = new Redis(
    process.env.REDIS_URL || "redis://127.0.0.1:6379",
    { maxRetriesPerRequest: null },
);
const messageQueue = new Queue("twilio-messages", {
    connection: redisConnection,
});

// =========================================================
// 🗄️ SAAS MULTI-TENANT DATABASE SCHEMAS
// =========================================================

const organizationSchema = new mongoose.Schema({
    businessName: { type: String, required: true },
    twilioNumber: { type: String, required: true, unique: true },
    dispatchFee: { type: String, default: "$149" },
    reviewLink: { type: String, default: "https://g.page/review" },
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

const leadSchema = new mongoose.Schema({
    businessName: { type: String, required: true },
    ownerName: { type: String, required: true },
    email: { type: String, required: true },
    phone: { type: String, required: true },
    createdAt: { type: Date, default: Date.now },
});
const Lead = mongoose.model("Lead", leadSchema);

function cleanJsonString(str) {
    return str
        .replace(/```json/g, "")
        .replace(/```/g, "")
        .trim();
}

// =========================================================
// 🛡️ ACCESS CONTROL MIDDLEWARE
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

const requireMasterAuth = (req, res, next) => {
    const token = req.cookies.master_token;
    if (!token) return res.redirect("/master-login");
    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        if (decoded.role !== "god_mode") throw new Error("Invalid clearance");
        next();
    } catch (err) {
        res.clearCookie("master_token");
        return res.redirect("/master-login");
    }
};

// 🛡️ RATE LIMITERS
const webhookLimiter = rateLimit({
    windowMs: 1 * 60 * 1000, // 1 minute
    max: 20, // Max 20 texts per minute from a single IP
    message: "Too many requests, please try again later.",
});

const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    message: "Too many login attempts.",
});

// =========================================================
// 🚀 PUBLIC FRONT DOOR & LEAD CAPTURE
// =========================================================

app.get("/", (req, res) => {
    res.render("landing", { success: req.query.success });
});

app.post("/api/waitlist", async (req, res) => {
    try {
        const { businessName, ownerName, email, phone } = req.body;
        const newLead = new Lead({ businessName, ownerName, email, phone });
        await newLead.save();
        res.redirect("/?success=true");
    } catch (error) {
        res.status(500).send("Error joining waitlist.");
    }
});

// =========================================================
// 🔑 TENANT AUTHENTICATION ROUTES
// =========================================================

app.get("/login", (req, res) => res.render("login"));

app.post("/login", loginLimiter, async (req, res) => {
    const { email, password } = req.body;
    try {
        const org = await Organization.findOne({ ownerEmail: email });
        if (!org) return res.render("login", { error: "Invalid credentials." });
        const isMatch = await bcrypt.compare(password, org.password);
        if (!isMatch)
            return res.render("login", { error: "Invalid credentials." });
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
// 📲 MULTI-TENANT WEBHOOK (NOW ASYNCHRONOUS)
// ---------------------------------------------------------
app.post("/webhook", webhookLimiter, async (req, res) => {
    const incomingMsg = req.body.Body || "";
    const customerNumber = req.body.From || "";
    const twilioNumber = req.body.To || "";

    // 1. Instantly accept the payload and release Twilio's server lock
    res.type("text/xml").send("<Response></Response>");

    // 2. Toss the heavy lifting into the Redis Queue
    await messageQueue.add("process-twilio-message", {
        incomingMsg,
        customerNumber,
        twilioNumber,
    });
    console.log(`📥 Message from ${customerNumber} added to Redis Queue.`);
});

// =========================================================
// 🏭 THE BACKGROUND WORKER (PROCESSES QUEUE IN ISOLATION)
// =========================================================
const worker = new Worker(
    "twilio-messages",
    async (job) => {
        const { incomingMsg, customerNumber, twilioNumber } = job.data;
        console.log(`⚙️ Processing job for ${customerNumber}...`);

        try {
            const org = await Organization.findOne({
                twilioNumber: twilioNumber,
            });
            if (!org) return;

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
          You are Sarah, the Senior Triage Manager for ${org.businessName}. 
          Recent conversation history:
          ${conversationContext}

          🧠 MEMORY DIRECTIVE: Use history ONLY for name/address. NEVER use past prices. CURRENT dispatch fee is exactly ${org.dispatchFee}. 

          🎯 INTENT CLASSIFICATION:
          1. "emergency": Physical issue needing a tech.
          2. "casual": Saying "thank you", "hello".
          3. "support": General questions.

          If "emergency", extract data. If "casual"/"support", leave structuredData blank.
          CRITICAL RULE: MUST ALWAYS RESPOND IN PURE JSON.
          {
            "intent": "emergency" | "casual" | "support",
            "whatsappReply": "Your reply.",
            "structuredData": {
               "clientName": "", "issueType": "", "urgency": "", "location": "", "details": "", "essentialTools": []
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
                "I'm here. Could you confirm those details for me?";
            let messageIntent = "emergency";

            try {
                const rawText = cleanJsonString(result.response.text());
                parsedData = JSON.parse(rawText);
                botResponse = parsedData.whatsappReply || botResponse;
                messageIntent = parsedData.intent || "emergency";
            } catch (parseError) {
                parsedData = { structuredData: {} };
            }

            if (
                messageIntent === "emergency" &&
                parsedData.structuredData &&
                (parsedData.structuredData.issueType ||
                    parsedData.structuredData.location)
            ) {
                // SECURITY: Explicit orgId scoping enforced
                let ticket = await Ticket.findOne({
                    organizationId: org._id,
                    phoneNumber: customerNumber,
                    status: "Open",
                });
                if (ticket) {
                    ticket.clientName =
                        parsedData.structuredData.clientName ||
                        ticket.clientName;
                    ticket.issueType =
                        parsedData.structuredData.issueType || ticket.issueType;
                    ticket.urgency =
                        parsedData.structuredData.urgency || ticket.urgency;
                    ticket.location =
                        parsedData.structuredData.location || ticket.location;
                    ticket.details =
                        parsedData.structuredData.details || ticket.details;
                    if (
                        parsedData.structuredData.essentialTools &&
                        parsedData.structuredData.essentialTools.length > 0
                    ) {
                        ticket.essentialTools =
                            parsedData.structuredData.essentialTools;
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
                        essentialTools:
                            parsedData.structuredData.essentialTools || [],
                    });
                    await newTicket.save();
                }
            }

            user.history.push(`Dispatcher: ${botResponse}`);
            await user.save();

            // 3. The Worker uses the Twilio Outbound API to send the reply back
            await twilioClient.messages.create({
                body: botResponse,
                from: twilioNumber,
                to: customerNumber,
            });
            console.log(`✅ Outbound reply sent to ${customerNumber}`);
        } catch (error) {
            console.error("Worker Execution Error:", error);
        }
    },
    { connection: redisConnection },
);

// ---------------------------------------------------------
// 🖥️ SECURE COMMAND CENTER ROUTES
// ---------------------------------------------------------

app.get("/dashboard", requireAuth, async (req, res) => {
    try {
        const org = await Organization.findById(req.orgId);
        // SECURITY: DB level isolation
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
        if (!updatedTicket) return res.status(404).json({ success: false });
        const org = await Organization.findById(req.orgId);

        try {
            await twilioClient.messages.create({
                body: `🚨 *${org.businessName} Update:* \nGreat news! A technician has been officially dispatched and is currently en route to ${updatedTicket.location || "your location"}.`,
                from: org.twilioNumber,
                to: updatedTicket.phoneNumber,
            });
        } catch (err) {
            console.error(err.message);
        }

        res.json({ success: true, ticket: updatedTicket });
    } catch (error) {
        res.status(500).json({ success: false });
    }
});

app.post("/api/resolve/:id", requireAuth, async (req, res) => {
    try {
        const updatedTicket = await Ticket.findOneAndUpdate(
            { _id: req.params.id, organizationId: req.orgId },
            { status: "Resolved" },
            { new: true },
        );
        if (!updatedTicket) return res.status(404).json({ success: false });
        const org = await Organization.findById(req.orgId);

        setTimeout(async () => {
            try {
                await twilioClient.messages.create({
                    body: `Hi ${updatedTicket.clientName || "there"}, thank you for choosing ${org.businessName}! We hope the issue is fully resolved. If our technician provided 5-star service, we'd love a quick review here: ${org.reviewLink || "https://google.com"}`,
                    from: org.twilioNumber,
                    to: updatedTicket.phoneNumber,
                });
            } catch (err) {
                console.error(err.message);
            }
        }, 7200000);

        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ success: false });
    }
});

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

app.get("/analytics", requireAuth, async (req, res) => {
    try {
        const org = await Organization.findById(req.orgId);
        const tickets = await Ticket.find({
            organizationId: req.orgId,
            status: "Resolved",
        });

        const feeNumber =
            parseInt(org.dispatchFee.replace(/[^0-9]/g, ""), 10) || 0;
        let totalRevenue = 0;
        const customerMap = {};

        tickets.forEach((t) => {
            totalRevenue += feeNumber;
            if (!customerMap[t.phoneNumber]) {
                customerMap[t.phoneNumber] = { count: 0 };
            }
            customerMap[t.phoneNumber].count += 1;
        });

        const uniqueCustomers = Object.keys(customerMap).length;
        const repeatCustomers = Object.values(customerMap).filter(
            (c) => c.count > 1,
        ).length;
        const ltv =
            uniqueCustomers > 0
                ? (totalRevenue / uniqueCustomers).toFixed(2)
                : 0;
        const repeatRate =
            uniqueCustomers > 0
                ? Math.round((repeatCustomers / uniqueCustomers) * 100)
                : 0;

        res.render("analytics", {
            org,
            uniqueCustomers,
            repeatCustomers,
            ltV: ltv,
            repeatRate,
            totalRevenue,
        });
    } catch (error) {
        res.status(500).send("Error loading analytics");
    }
});

// ---------------------------------------------------------
// 👑 GOD-MODE: SECURE SUPER ADMIN ROUTES
// ---------------------------------------------------------
app.get("/master-login", (req, res) =>
    res.render("master-login", { error: null }),
);

app.post("/master-login", loginLimiter, (req, res) => {
    if (req.body.password === MASTER_PASSWORD) {
        const token = jwt.sign({ role: "god_mode" }, JWT_SECRET, {
            expiresIn: "1h",
        });
        res.cookie("master_token", token, { httpOnly: true, secure: true });
        res.redirect("/pranav-admin");
    } else {
        res.render("master-login", { error: "INVALID CLEARANCE" });
    }
});

app.get("/master-logout", (req, res) => {
    res.clearCookie("master_token");
    res.redirect("/master-login");
});

app.get("/pranav-admin", requireMasterAuth, async (req, res) => {
    try {
        const orgs = await Organization.find();
        const orgData = await Promise.all(
            orgs.map(async (o) => {
                const resolvedTickets = await Ticket.countDocuments({
                    organizationId: o._id,
                    status: "Resolved",
                });
                const fee =
                    parseInt(o.dispatchFee.replace(/[^0-9]/g, ""), 10) || 0;
                return {
                    name: o.businessName,
                    email: o.ownerEmail,
                    tickets: resolvedTickets,
                    revenue: resolvedTickets * fee,
                };
            }),
        );

        const leads = await Lead.find().sort({ createdAt: -1 });
        res.render("admin", { orgs: orgData, leads: leads });
    } catch (error) {
        res.status(500).send("Admin access error");
    }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () =>
    console.log(`🚀 Secure SaaS Engine live on port ${PORT}`),
);
