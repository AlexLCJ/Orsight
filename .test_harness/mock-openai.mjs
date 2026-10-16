/**
 * Mock OpenAI Compatible Server for Pi Agent MVP End-to-End Test
 * 
 * This mock server simulates an OpenAI-compatible API endpoint that:
 * - Records all incoming requests (messages, tools, Authorization header)
 * - Returns a fixed response with the required disclaimer
 * - Validates that tools are not sent (zero-tools mode)
 * - Uses a fake API key throughout
 */

import http from "node:http";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { writeFileSync, mkdirSync } from "node:fs";

const MOCK_PORT = parseInt(process.env.MOCK_PORT || "8767", 10);
const MOCK_API_KEY = "sk-MOCK-FAKE-KEY-FOR-E2E-TEST-0001";
const MOCK_REPLY = "今日市场窄幅震荡，量能萎缩。以上内容仅供参考，不构成投资建议。";

// Request log storage
const requestLog = [];

// Log file path
const LOG_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "mock-requests.json");

// Ensure directory exists
const logDir = path.dirname(LOG_FILE);
try {
  mkdirSync(logDir, { recursive: true });
} catch (e) {
  // Directory might already exist
}

function createMockOpenAIServer() {
  return http.createServer((req, res) => {
    const requestId = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const logs = [];
    
    const log = (msg) => {
      logs.push(msg);
      console.log(`[MOCK] ${requestId} ${msg}`);
    };

    let body = "";
    req.on("data", (chunk) => {
      body += chunk.toString();
    });

    req.on("end", () => {
      try {
        const parsedBody = JSON.parse(body);
        
        // Log request details
        const logEntry = {
          requestId,
          method: req.method,
          url: req.url,
          headers: {
            authorization: req.headers.authorization,
            "content-type": req.headers["content-type"],
          },
          body: parsedBody,
          timestamp: new Date().toISOString(),
        };
        
        requestLog.push(logEntry);
        
        // Write to file for external access
        try {
          writeFileSync(LOG_FILE, JSON.stringify(requestLog, null, 2), "utf-8");
        } catch (e) {
          console.error("[MOCK] Failed to write log:", e.message);
        }
        
        log(`POST ${req.url} | Auth: ${req.headers.authorization} | Body: ${JSON.stringify(parsedBody).slice(0, 500)}...`);
        
        // Validate request structure
        const isValid = validateRequest(parsedBody, log);
        
        if (!isValid) {
          log(`INVALID REQUEST - returning 400`);
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Invalid request structure" }));
          return;
        }
        
        // Validate zero-tools mode
        if (parsedBody.tools !== undefined && parsedBody.tools !== null) {
          if (Array.isArray(parsedBody.tools) && parsedBody.tools.length > 0) {
            log(`ERROR: Tools should be empty but received: ${JSON.stringify(parsedBody.tools)}`);
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Tools should not be sent in zero-tools mode" }));
            return;
          } else if (!Array.isArray(parsedBody.tools)) {
            log(`ERROR: tools field exists but is not an array`);
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "tools must be an empty array or undefined" }));
            return;
          }
        }
        
        // Validate Authorization header uses our fake key
        const expectedAuth = `Bearer ${MOCK_API_KEY}`;
        if (req.headers.authorization !== expectedAuth) {
          log(`ERROR: Expected Authorization: ${expectedAuth}, got: ${req.headers.authorization}`);
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Invalid API key" }));
          return;
        }
        
        log(`VALID REQUEST - returning 200 with mock response`);
        
        // Return mock OpenAI stream response
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          "Connection": "keep-alive",
        });
        
        // Stream a single completion event
        const completion = {
          id: "chatcmc-mock-e2e-test",
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model: parsedBody.model || "mock-model",
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content: MOCK_REPLY },
              finish_reason: null,
            },
          ],
        };
        
        res.write(`data: ${JSON.stringify(completion)}\n\n`);
        
        const usage = {
          id: "chatcmc-mock-e2e-test",
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: parsedBody.model || "mock-model",
          choices: [{ index: 0, finish_reason: "stop" }],
          usage: { prompt_tokens: 50, completion_tokens: 30, total_tokens: 80 },
        };
        
        res.write(`data: ${JSON.stringify(usage)}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
        
      } catch (err) {
        log(`PARSE ERROR: ${err.message}`);
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
  });
}

function validateRequest(body, log) {
  if (!body || typeof body !== "object") {
    log("ERROR: Body is not an object");
    return false;
  }
  
  if (!Array.isArray(body.messages)) {
    log("ERROR: messages field is required and must be an array");
    return false;
  }
  
  if (body.messages.length === 0) {
    log("ERROR: messages array cannot be empty");
    return false;
  }
  
  // Check for system message
  const hasSystem = body.messages.some(m => m.role === "system");
  if (!hasSystem) {
    log("WARNING: No system message found");
  }
  
  // Check for user message
  const hasUser = body.messages.some(m => m.role === "user");
  if (!hasUser) {
    log("ERROR: No user message found");
    return false;
  }
  
  // Validate tool presence
  if (body.tools !== undefined) {
    log(`INFO: tools field present: ${Array.isArray(body.tools) ? `array(${body.tools.length})` : typeof body.tools}`);
  }
  
  log(`REQUEST VALID: ${body.messages.length} messages, tools=${body.tools ? 'present' : 'not sent'}`);
  return true;
}

async function startMockServer() {
  return new Promise((resolve, reject) => {
    const server = createMockOpenAIServer();
    server.on("error", reject);
    server.listen(MOCK_PORT, "127.0.0.1", () => {
      console.log(`[MOCK] OpenAI compatible server listening on http://127.0.0.1:${MOCK_PORT}`);
      resolve(server);
    });
  });
}

function getRequestLog() {
  return requestLog;
}

function clearRequestLog() {
  requestLog.length = 0;
}

// Export for testing
export { startMockServer, getRequestLog, clearRequestLog, MOCK_PORT, MOCK_API_KEY };

// Run if called directly
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  startMockServer().catch(err => {
    console.error("[MOCK] Failed to start:", err);
    process.exit(1);
  });
}
