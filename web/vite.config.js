import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
const api = process.env.HUSH_API || "http://localhost:3000";
const proxy = Object.fromEntries(["/api", "/uploads", "/avatars"].map(p => [p, api]));
export default defineConfig({ plugins: [react()], build: { target: "es2022", assetsInlineLimit: 0 }, server: { proxy: { ...proxy, "/socket.io": { target: api, ws: true } } } });
