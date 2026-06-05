import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { GoogleGenAI, Modality } from '@google/genai';
import * as types from '@google/genai';
import { WebSocketServer, WebSocket } from 'ws';
import { readFile } from 'fs/promises';
import dotenv from 'dotenv';
import os from 'os';

dotenv.config();

const GOOGLE_API_KEY = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;

export function createBlob(audioData: string): types.Blob {
  return {data: audioData, mimeType: 'audio/pcm;rate=16000'};
}

export function debug(data: object): string {
  return JSON.stringify(data);
}

async function main() {
  const options: types.GoogleGenAIOptions = {
    vertexai: false,
    apiKey: GOOGLE_API_KEY,
  };
  const model = 'gemini-3.1-flash-live-preview';

  const ai = new GoogleGenAI(options);
  const config: types.LiveConnectConfig = {
    responseModalities: [
        Modality.AUDIO,
    ],
    outputAudioTranscription: {},
    speechConfig: {
      voiceConfig: {
        prebuiltVoiceConfig: {
          voiceName: 'Zephyr',
        },
      },
    },
    tools: [
      { googleSearch: {} },
    ],
  };

  const app = new Hono();

  app.use('/*', cors());

  app.get('/', async (c) => {
    const html = await readFile('./index.html', 'utf-8');
    return c.html(html);
  });

  const port = 8000;

  const server = serve({
    fetch: app.fetch,
    port,
    hostname: '0.0.0.0',
  });

  const wss = new WebSocketServer({ server });

  wss.on('connection', async (socket) => {
    console.log('WebSocket client connected. Initializing Gemini Live Session...');

    let session: any = null;

    try {
      session = await ai.live.connect({
        model: model,
        config,
        callbacks: {
          onopen: () => {
            console.log('Gemini Live Session Opened for connected client');
          },
          onmessage: (message: types.LiveServerMessage) => {
            console.log('Received message from Gemini Live: %s\n', debug(message));

            // Handle audio output transcription
            if (message.serverContent && message.serverContent.outputTranscription) {
              console.log('Received output transcription:', message.serverContent.outputTranscription.text);
              const transcription = message.serverContent.outputTranscription.text;
              if (socket.readyState === WebSocket.OPEN) {
                socket.send(JSON.stringify({type: 'textStream', data: transcription}));
              }
            }

            // Handle audio data
            if (
              message.serverContent &&
              message.serverContent.modelTurn &&
              message.serverContent.modelTurn.parts &&
              message.serverContent.modelTurn.parts.length > 0
            ) {
              message.serverContent.modelTurn.parts.forEach((part) => {
                if (part.inlineData && part.inlineData.data) {
                  const audioData = part.inlineData.data;
                  if (socket.readyState === WebSocket.OPEN) {
                    socket.send(JSON.stringify({type: 'audioStream', data: audioData}));
                  }
                }
              });
            }
          },
          onerror: (e) => {
            console.error('Gemini Live Session Error:', e);
          },
          onclose: (e: any) => {
            console.log('Gemini Live Session Closed. Code:', e?.code, 'Reason:', e?.reason);
          },
        },
      });
    } catch (err) {
      console.error('Failed to establish Gemini Live Session:', err);
      socket.close();
      return;
    }

    socket.on('message', (data) => {
      try {
        const message = JSON.parse(data.toString());

        if (message.type === 'contentUpdateText') {
          if (session) {
            session.sendClientContent({turns: message.text, turnComplete: true});
          }
        } else if (message.type === 'realtimeInput') {
          if (session) {
            session.sendRealtimeInput({audio: createBlob(message.audioData)});
          }
        }
      } catch (error) {
        console.error('Error parsing WebSocket message:', error);
      }
    });

    socket.on('close', () => {
      console.log('WebSocket client disconnected');
      if (session) {
        try {
          session.close();
        } catch (e) {
          console.error('Error closing Gemini Live Session:', e);
        }
      }
    });

    socket.on('error', (error) => {
      console.error('WebSocket error:', error);
      if (session) {
        try {
          session.close();
        } catch (e) {
          // ignore
        }
      }
    });
  });

  console.log(`Server running on http://localhost:${port}`);
  console.log(`Server running on http://0.0.0.0:${port}`);
  
  // Print out available network interfaces for easy Tailscale / LAN access
  const interfaces = os.networkInterfaces();
  console.log('\nAvailable on your network at:');
  for (const name of Object.keys(interfaces)) {
    for (const net of interfaces[name] || []) {
      if (net.family === 'IPv4') {
        console.log(`  - http://${net.address}:${port} (${name})`);
      }
    }
  }
}

main();