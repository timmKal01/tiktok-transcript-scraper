# The browser image and "playwright" in package.json must be the same version: change both together.
FROM apify/actor-node:24 AS builder

COPY --chown=myuser:myuser package*.json .npmrc ./
RUN npm ci --include=dev --audit=false
COPY --chown=myuser:myuser . ./
RUN npm run build

FROM apify/actor-node-playwright-chrome:24-1.66.0-slim

COPY --chown=myuser:myuser package*.json .npmrc ./
RUN npm --quiet set progress=false \
    && npm ci --omit=dev \
    && echo "Installed NPM packages:" \
    && (npm list --omit=dev --all || true) \
    && node --version \
    && rm -rf ~/.npm

COPY --from=builder --chown=myuser:myuser /usr/src/app/dist ./dist

# Start the browser once, the same way a run does. If Chromium and Playwright don't match, the build fails, not a run.
RUN node --input-type=module -e "const { launchBrowser } = await import('./dist/browser.js'); const b = await launchBrowser(); console.log('Chromium starts:', b.version()); await b.close();"

COPY --chown=myuser:myuser . ./

CMD ["node", "dist/main.js"]
