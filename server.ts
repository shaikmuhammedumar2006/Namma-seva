import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import dotenv from "dotenv";

dotenv.config();

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());

  // API route for emergency alerts
  app.post("/api/send-alert", async (req, res) => {
    const { phone, location, message } = req.body;
    
    // Priority: 1. Body phone, 2. Env variable, 3. Hardcoded fallback
    let targetPhone = phone || process.env.EMERGENCY_CONTACT_PHONE || "916361428675";
    const accessToken = process.env.WHATSAPP_ACCESS_TOKEN;
    const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;

    // Clean phone number: Meta expects digits only (no '+' or spaces)
    targetPhone = targetPhone.replace(/\D/g, "");

    console.log(`[WhatsApp] Sending 'namma_seva' template to: ${targetPhone}`);

    // Validation
    if (!accessToken || !phoneNumberId) {
      console.error("[WhatsApp] Error: Missing credentials in .env");
      return res.status(500).json({ 
        success: false, 
        error: "Server configuration error: Missing WhatsApp credentials." 
      });
    }

    if (!location || !message) {
      return res.status(400).json({ 
        success: false, 
        error: "Missing required fields: location and message are mandatory." 
      });
    }

    try {
      const payload = {
        messaging_product: "whatsapp",
        to: targetPhone,
        type: "template",
        template: {
          name: "namma_seva",
          language: {
            code: "en"
          },
          components: [
            {
              type: "body",
              parameters: [
                {
                  type: "text",
                  text: location
                },
                {
                  type: "text",
                  text: message
                }
              ]
            }
          ]
        }
      };

      const response = await fetch(
        `https://graph.facebook.com/v18.0/${phoneNumberId}/messages`,
        {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
        }
      );

      const data = await response.json();

      if (response.ok) {
        console.log("[WhatsApp] Success:", JSON.stringify(data));
        return res.json({ 
          success: true, 
          message: "WhatsApp alert sent successfully", 
          whatsapp_response: data 
        });
      } else {
        console.error("[WhatsApp] API Error:", JSON.stringify(data, null, 2));
        
        const errorType = data.error?.type;
        const errorMessage = data.error?.message || "Unknown WhatsApp API error";
        const errorCode = data.error?.code;
        const errorSubcode = data.error?.error_subcode;

        // Specific handling for OAuthException (Token/ID issues)
        if (errorType === "OAuthException") {
          let userFriendlyMessage = "WhatsApp authentication failed.";
          
          if (errorCode === 190 || errorSubcode === 463 || errorMessage.includes("expired")) {
            userFriendlyMessage = "WhatsApp Access Token has expired. Please generate a new one in the Meta Developer Portal.";
          } else if (errorCode === 100 || errorMessage.includes("phone_number_id")) {
            userFriendlyMessage = "Invalid WhatsApp Phone Number ID. Please check your configuration.";
          } else if (errorMessage.includes("permission")) {
            userFriendlyMessage = "The WhatsApp token does not have permission to send messages from this ID.";
          }

          return res.status(401).json({ 
            success: false, 
            error: userFriendlyMessage,
            instruction: "Update WHATSAPP_ACCESS_TOKEN or WHATSAPP_PHONE_NUMBER_ID in the AI Studio Secrets panel.",
            details: data.error
          });
        }

        // Template issues
        if (errorMessage.includes("template")) {
          return res.status(400).json({
            success: false,
            error: "WhatsApp Template Error: Ensure the 'namma_seva' template is approved in your Meta WhatsApp Manager.",
            details: data.error
          });
        }

        return res.status(response.status).json({ 
          success: false, 
          error: errorMessage, 
          details: data.error 
        });
      }
    } catch (error) {
      console.error("[WhatsApp] Network/Server Error:", error);
      return res.status(500).json({ 
        success: false, 
        error: "Internal server error while sending WhatsApp message" 
      });
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
