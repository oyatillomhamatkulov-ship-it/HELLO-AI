
const express = require("express");
const Groq = require("groq-sdk");
const path = require("path");
require("dotenv").config();

const app = express();

app.use(express.json({ limit: "20mb" }));
app.use(express.static(path.join(__dirname, "public")));

const groq = new Groq({
    apiKey: process.env.GROQ_API_KEY,
    timeout: 60000,
    maxRetries: 2
});

const AI_MODEL = "openai/gpt-oss-120b";

// MATNNI INGLIZCHAGA TARJIMA QILISH
async function tarjima(prompt) {
    if (!process.env.GROQ_API_KEY) {
        throw new Error("GROQ_API_KEY .env faylida topilmadi.");
    }

    const result = await groq.chat.completions.create({
        model: AI_MODEL,
        messages: [
            {
                role: "system",
                content: "Translate the user's description into detailed English for an AI image generator. Preserve all requested details. Return only the English translation."
            },
            {
                role: "user",
                content: prompt
            }
        ]
    });

    return result.choices[0].message.content.trim();
}

// HELLO AI CHAT
app.post("/chat", async (req, res) => {
    try {
        const { messages } = req.body;

        if (!Array.isArray(messages)) {
            return res.status(400).json({
                reply: "Xabarlar noto'g'ri yuborildi."
            });
        }

        const response = await groq.chat.completions.create({
            model: AI_MODEL,
            messages: [
                {
                    role: "system",
                    content: "Sen HELLO AI nomli yordamchisan. HELLO AI ilovasini OYATILLO yaratgan. O'zingni ChatGPT deb tanishtirma. Har doim o'zbek tilida javob ber. Foydalanuvchiga tushunarli va foydali yordam ber."
                },
                ...messages.slice(-20)
            ]
        });

        res.json({
            reply: response.choices[0].message.content
        });

    } catch (error) {
        console.error("CHAT XATOLIGI:", error);

        res.status(500).json({
            reply: "AI bilan bog'lanishda xatolik: " + error.message
        });
    }
});

// RASM YARATISH
app.post("/generate-image", async (req, res) => {
    try {
        const { prompt } = req.body;

        if (!prompt || !prompt.trim()) {
            return res.status(400).json({
                error: "Rasm tavsifini yozing."
            });
        }

        if (!process.env.POLLINATIONS_API_KEY) {
            return res.status(500).json({
                error: "Pollinations API kaliti topilmadi."
            });
        }

        const englishPrompt = await tarjima(prompt);

        const url =
            "https://gen.pollinations.ai/image/" +
            encodeURIComponent(englishPrompt) +
            "?model=black-forest-labs/flux.1-schnell";

        const response = await fetch(url, {
            headers: {
                Authorization: `Bearer ${process.env.POLLINATIONS_API_KEY}`
            },
            signal: AbortSignal.timeout(120000)
        });

        if (!response.ok) {
            const errorText = await response.text();
            throw new Error(
                "Pollinations: " + response.status + " " + errorText
            );
        }

        const contentType =
            response.headers.get("content-type") || "image/jpeg";

        const imageBuffer = Buffer.from(await response.arrayBuffer());

        res.json({
            image: `data:${contentType};base64,${imageBuffer.toString("base64")}`
        });

    } catch (error) {
        console.error("RASM XATOLIGI:", error);

        res.status(500).json({
            error: "Rasm yaratishda xatolik: " + error.message
        });
    }
});

// SERVERNI ISHGA TUSHIRISH
const PORT = process.env.PORT || 3000;

app.listen(PORT, "0.0.0.0", () => {
    console.log("================================");
    console.log("HELLO AI ishga tushdi!");
    console.log("Chat: faol");
    console.log("Rasm yaratish: faol");
    console.log("Video xizmati: olib tashlandi");
    console.log("Port: " + PORT);
    console.log("================================");
});
