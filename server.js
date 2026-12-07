
const express = require("express");
const Groq = require("groq-sdk");
const path = require("path");
const { randomUUID } = require("crypto");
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

const AGNES_URL = "https://apihub.agnes-ai.com";
const VIDEO_MODEL = "agnes-video-2.5-flash";

// Video vazifalarini vaqtincha xotirada saqlash
const videoTasks = new Map();

function kutish(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

// AGNES API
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

// CHAT
app.post("/chat", async (req, res) => {
    try {
        const { messages } = req.body;

        if (!Array.isArray(messages)) {
            return res.status(400).json({
                reply: "Xabarlar noto'g'ri yuborildi."
            });
        }

        if (!process.env.GROQ_API_KEY) {
            throw new Error("GROQ_API_KEY topilmadi.");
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
            throw new Error("Pollinations: " + response.status + " " + errorText);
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

// AGNES NAVBATI TO'LIGINI ANIQLASH
function navbatTolami(data, status) {
    const message = JSON.stringify(data || {}).toLowerCase();

    return (
        status === 503 &&
        (
            message.includes("video_queue_full") ||
            message.includes("video query is full") ||
            message.includes("queue is full")
        )
    );
}

// VIDEO YARATISHNI ORQA FONDA BAJARISH
async function videoYaratish(task, videoBody) {
    const kutishVaqtlari = [30000, 60000, 120000];

    for (let urinish = 0; urinish <= kutishVaqtlari.length; urinish++) {
        try {
            task.status = "processing";
            task.message = `Video yaratish urinishi: ${urinish + 1}`;

            const response = await agnesRequest(
                AGNES_URL + "/v1/videos",
                {
                    method: "POST",
                    body: JSON.stringify(videoBody)
                }
            );

            const text = await response.text();

            let data = {};
            try {
                data = JSON.parse(text);
            } catch {
                data = { message: text };
            }

            if (!response.ok) {
                if (
                    navbatTolami(data, response.status) &&
                    urinish < kutishVaqtlari.length
                ) {
                    const delay = kutishVaqtlari[urinish];

                    task.status = "queued";
                    task.message =
                        `${delay / 1000} soniyadan keyin qayta uriniladi.`;

                    console.log(task.message);

                    await kutish(delay);
                    continue;
                }

                throw new Error(
                    data.error?.message ||
                    data.message ||
                    "Agnes video xatosi: " + response.status
                );
            }

            const videoId = data.video_id || data.id;

            if (!videoId) {
                throw new Error("Agnes video ID qaytarmadi.");
            }

            task.providerVideoId = videoId;
            task.status = "processing";
            task.message = "Video yaratish boshlandi.";

            console.log("Agnes video ID:", videoId);
            return;

        } catch (error) {
            console.error("VIDEO URINISH XATOSI:", error.message);

            task.status = "failed";
            task.error = error.message;
            task.message = "Video yaratilmadi.";

            return;
        }
    }
}

// VIDEO YARATISH SO'ROVI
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

        if (image && (
            typeof image !== "string" ||
            !image.startsWith("data:image/")
        )) {
            return res.status(400).json({
                error: "Rasm formati noto'g'ri."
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
            videoBody.first_frame = image;
        }

        const localId = randomUUID();

        const task = {
            status: "queued",
            message: "Video navbatga qo'yildi.",
            providerVideoId: null,
            video: null,
            error: null,
            createdAt: Date.now()
        };

        videoTasks.set(localId, task);

        // Video yaratish foydalanuvchini kutdirmasdan boshlanadi
        videoYaratish(task, videoBody).catch(error => {
            task.status = "failed";
            task.error = error.message;
        });

        res.json({
            videoId: localId,
            model: VIDEO_MODEL,
            message: "Video yaratish boshlandi."
        });

    } catch (error) {
        console.error("VIDEO SO'ROV XATOSI:", error);

        res.status(500).json({
            error: "Video yaratishda xatolik: " + error.message
        });
    }
});

// VIDEO HOLATINI TEKSHIRISH
app.get("/video-status/:videoId", async (req, res) => {
    try {
        const videoId = req.params.videoId;

        const task = videoTasks.get(videoId);

        if (task) {
            if (task.status === "queued" || !task.providerVideoId) {
                return res.json({
                    status: task.status,
                    message: task.message,
                    video: null,
                    error: task.error
                });
            }

            if (task.status === "failed") {
                return res.json({
                    status: "failed",
                    video: null,
                    error: task.error
                });
            }

            const url =
                AGNES_URL +
                "/agnesapi?video_id=" +
                encodeURIComponent(task.providerVideoId) +
                "&model_name=" +
                encodeURIComponent(VIDEO_MODEL);

            const response = await agnesRequest(url, {
                method: "GET"
            });

            const data = await response.json();

            if (!response.ok) {
                return res.status(502).json({
                    status: "processing",
                    video: null,
                    error: "Video holatini tekshirishda xatolik."
                });
            }

            const status = data.status || data.data?.status;
            const video = data.url || data.data?.url || null;

            return res.json({
                status: status || "processing",
                video,
                error: data.error || null
            });
        }

        // Eski video ID lar uchun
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
            return res.status(502).json({
                error: "Video holatini tekshirib bo'lmadi."
            });
        }

        res.json({
            status: data.status || data.data?.status,
            video: data.url || data.data?.url || null,
            error: data.error || null
        });

    } catch (error) {
        console.error("VIDEO STATUS XATOSI:", error);

        res.status(500).json({
            error: "Video holatini tekshirishda xatolik."
        });
    }
});

// SERVER
const PORT = process.env.PORT || 3000;

app.listen(PORT, "0.0.0.0", () => {
    console.log("================================");
    console.log("HELLO AI ishga tushdi!");
    console.log("Port: " + PORT);
    console.log("================================");
});
