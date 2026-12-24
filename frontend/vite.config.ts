import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const rootDir = fileURLToPath(new URL('.', import.meta.url));
const distDir = join(rootDir, 'dist');

// The app only needs its own files and Hugging Face model downloads.
// Hugging Face can redirect file downloads to its *.hf.co and
// *.huggingface.co download hosts.
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self' https://huggingface.co https://*.hf.co https://*.huggingface.co",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-src 'none'",
].join('; ');

/** Add the content security policy to the built HTML file. */
function localragSecurityPolicy(): Plugin {
  return {
    name: 'localrag-security-policy',
    apply: 'build',
    transformIndexHtml(html) {
      const meta = `<meta http-equiv="Content-Security-Policy" content="${CONTENT_SECURITY_POLICY}" />`;
      // Place the policy first so it covers every script and style in the page.
      return html.replace('<head>', `<head>\n    ${meta}`);
    },
  };
}

/**
 * Large files that are only needed for optional features (PDF reading, model
 * workers and the ONNX runtime). They are cached when first used, not during
 * service worker install, so the app opens faster and uses less disk at start.
 */
function isRuntimeAsset(file: string): boolean {
  return (
    /^assets\/(?:.*\.worker.*|pdf-.*\.js|ort-wasm.*)$/.test(file) || /\.wasm$/.test(file)
  );
}

function listFiles(dir: string, base = dir): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stats = statSync(full);
    if (stats.isDirectory()) {
      files.push(...listFiles(full, base));
    } else {
      files.push(relative(base, full).split(sep).join('/'));
    }
  }
  return files;
}

/**
 * Build a service worker after Vite writes the output files. The worker
 * precaches the app shell and pages, and caches heavy optional files when
 * first used. The worker gets a new version on each build.
 */
function localragServiceWorker(): Plugin {
  let version = '';
  return {
    name: 'localrag-service-worker',
    apply: 'build',
    buildStart() {
      version = `${Date.now().toString(36)}`;
    },
    closeBundle() {
      const files = listFiles(distDir)
        .filter((file) => file !== 'sw.js' && !file.endsWith('.map'))
        .sort();
      const precacheFiles = files.filter((file) => !isRuntimeAsset(file));
      const runtimeFiles = files.filter((file) => isRuntimeAsset(file));
      const precache = ['/', ...precacheFiles.map((file) => `/${file}`)];
      const runtime = runtimeFiles.map((file) => `/${file}`);
      const template = readFileSync(join(rootDir, 'sw-template.js'), 'utf8');
      const worker = template
        .replace('__BUILD_VERSION__', version)
        .replace('__PRECACHE_MANIFEST__', JSON.stringify(precache))
        .replace('__RUNTIME_MANIFEST__', JSON.stringify(runtime));
      writeFileSync(join(distDir, 'sw.js'), worker, 'utf8');
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), localragServiceWorker(), localragSecurityPolicy()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  worker: {
    format: 'es',
  },
});
