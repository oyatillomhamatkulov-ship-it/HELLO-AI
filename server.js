
const express = require("express");
const Groq = require("groq-sdk");
require("dotenv").config();
const path = require("path");

const app = express();

app.use(express.json({ limit: "20mb" }));
app.use(express.static(path.join(__dirname, "public")));

// GROQ AI
const groq = new Groq({
    apiKey: process.env.GROQ_API_KEY,
    timeout: 60000,
    maxRetries: 2
});

const AI_MODEL = "openai/gpt-oss-120b";

// VIDEO SOZLAMALARI
const AGNES_URL = "https://apihub.agnes-ai.com";
const VIDEO_MODEL = "agnes-video-2.5-flash";

// AGNES API SO'ROVI
async function agnesRequest(url, options = {}) {
    return fetch(url, {
        ...options,
        headers: {
            "Authorization": `Bearer ${process.env.AGNES_API_KEY}`,
            "Content-Type": "application/json",
            ...options.headers
        },
        signal: AbortSignal.timeout(60000)
    });
}

// MATNNI INGLIZCHAGA TARJIMA QILISH
async function tarjima(prompt) {
    const result = await groq.chat.completions.create({
        model: AI_MODEL,
        messages: [
            {
                role: "system",
                content: "Translate the user's description into detailed English for an AI generator. Preserve all requested details. Return only the English translation."
            },
            {
                role: "user",
                content: prompt
            }
        ]
    });

    return result.choices[0].message.content.trim();
}

// ASOSIY CHAT
app.post("/chat", async (req, res) => {
    try {
        const { messages } = req.body;

        if (!Array.isArray(messages)) {
            return res.status(400).json({
                reply: "Xabarlar noto'g'ri yuborildi."
            });
        }

        if (!process.env.GROQ_API_KEY) {
            throw new Error("GROQ_API_KEY .env faylida topilmadi.");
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
        console.error("\n========== CHAT XATOLIGI ==========");
        console.error(error);
        console.error("Sababi:", error.cause);
        console.error("Kod:", error.status);
        console.error("===================================\n");

        res.status(500).json({
            reply: "AI bilan bog'lanishda xatolik yuz berdi."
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
                Authorization:
                    `Bearer ${process.env.POLLINATIONS_API_KEY}`
            },
            signal: AbortSignal.timeout(120000)
        });

        if (!response.ok) {
            const errorText = await response.text();
            throw new Error(
                "Pollinations xatosi: " +
                response.status + " " + errorText
            );
        }

        const contentType =
            response.headers.get("content-type") || "image/jpeg";

        const imageBuffer = Buffer.from(
            await response.arrayBuffer()
        );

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

// VIDEO YARATISH
app.post("/generate-video", async (req, res) => {
    try {
        const { prompt, image } = req.body;

        if (!process.env.AGNES_API_KEY) {
            return res.status(500).json({
                error: "Agnes API kaliti topilmadi."
            });
        }

        if (!prompt || !prompt.trim()) {
            return res.status(400).json({
                error: "Video tavsifini yozing."
            });
        }

        const englishPrompt = await tarjima(prompt);

        const videoBody = {
            model: VIDEO_MODEL,
            prompt: englishPrompt,
            mode: image ? "keyframe" : "text",
            seconds: "5",
            size: "720P",
            aspect_ratio: "16:9",
            n: 1
        };

        if (image) {
            if (
                typeof image !== "string" ||
                !image.startsWith("data:image/")
            ) {
                return res.status(400).json({
                    error: "Rasm formati noto'g'ri."
                });
            }

            videoBody.first_frame = image;
        }

        const response = await agnesRequest(
            AGNES_URL + "/v1/videos",
            {
                method: "POST",
                body: JSON.stringify(videoBody)
            }
        );

        const data = await response.json();

        if (!response.ok) {
            console.error("AGNES VIDEO XATOSI:", data);

            return res.status(502).json({
                error: data.error?.message ||
                    data.message ||
                    "Video xizmatida xatolik yuz berdi."
            });
        }

        const videoId = data.video_id || data.id;

        if (!videoId) {
            return res.status(502).json({
                error: "Video ID qaytmadi."
            });
        }

        res.json({
            videoId,
            model: VIDEO_MODEL,
            message: "Video yaratish boshlandi."
        });

    } catch (error) {
        console.error("VIDEO XATOLIGI:", error);

        res.status(500).json({
            error: "Video yaratishda xatolik: " + error.message
        });
    }
});

// VIDEO HOLATINI TEKSHIRISH
app.get("/video-status/:videoId", async (req, res) => {
    try {
        const videoId = req.params.videoId;

        const url =
            AGNES_URL +
            "/agnesapi?video_id=" +
            encodeURIComponent(videoId) +
            "&model_name=" +
            encodeURIComponent(VIDEO_MODEL);

        const response = await agnesRequest(url, {
            method: "GET"
        });

        const data = await response.json();

        if (!response.ok) {
            console.error("VIDEO STATUS XATOSI:", data);

            return res.status(502).json({
                error: "Video holatini tekshirib bo'lmadi."
            });
        }

        res.json({
            status: data.status,
            video: data.url || null,
            error: data.error || null
        });

    } catch (error) {
        console.error("VIDEO TEKSHIRISH XATOSI:", error);

        res.status(500).json({
            error: "Video holatini tekshirishda xatolik."
        });
    }
});

// SERVERNI ISHGA TUSHIRISH
const PORT = process.env.PORT || 3000;

app.listen(PORT, "0.0.0.0", () => {
    console.log("================================");
    console.log("HELLO AI ishga tushdi!");
    console.log(`Port: ${PORT}`);
    console.log("================================");
});