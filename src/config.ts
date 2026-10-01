/**
 * RecoverAI Environment & API Configuration
 * =========================================
 * Provides dynamic backend API base URL:
 * - In local development: defaults to 'http://localhost:5000'
 * - In production (Render/Cloud): dynamically uses VITE_API_URL environment variable
 */

export const API_BASE_URL: string = (
  (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.VITE_API_URL)
    ? String(import.meta.env.VITE_API_URL).trim().replace(/\/+$/, '')
    : 'http://localhost:5000'
);

export default API_BASE_URL;
