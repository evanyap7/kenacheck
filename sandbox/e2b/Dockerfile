# E2B template for DETONATION_BACKEND=e2b. Build steps are in the README.
# Keep the image tag, the npm version and the browser build in step: change both numbers together.
FROM mcr.microsoft.com/playwright:v1.66.1-noble
# The image ships the browsers but not the npm package.
RUN mkdir -p /opt/kenacheck && cd /opt/kenacheck && npm init -y && npm install --omit=dev --no-audit --no-fund playwright@1.66.1
RUN chmod -R a+rX /opt/kenacheck /ms-playwright
# No USER line: E2B then runs commands as its default non-root user, which Chromium's own sandbox needs.
