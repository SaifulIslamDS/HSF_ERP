// @ts-check
import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { ExpressAdapter } from "@nestjs/platform-express";
import { HealthModule } from "../../dist/modules/health/health.module.js";

// The institutional read-only pilot registers its accepted R5 surface only when
// its complete server contract validates. If the pilot bundle is absent or
// incomplete the deployment still serves the verified health-only application.
/** @type {import("@nestjs/common").DynamicModule | null} */
let pilot = null;
/**
 * @type {{ createHostedComModule: (env: Record<string, string | undefined>) => import("@nestjs/common").DynamicModule | null }}
 */
let hosted;
try {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- optional pilot bundle resolved at runtime
  hosted = await import("../../dist/hosted/module.js");
  pilot = hosted.createHostedComModule(globalThis.process.env);
} catch {
  globalThis.console.error("Institutional pilot module unavailable; serving health only");
}

const app = await NestFactory.create(
  pilot ? { module: HealthModule, imports: [pilot] } : HealthModule,
  new ExpressAdapter(),
  { logger: ["error", "warn"] },
);
app.setGlobalPrefix("api/v1");
app.use(
  /**
   * @param {import("node:http").IncomingMessage} _request
   * @param {import("node:http").ServerResponse} response
   * @param {() => void} next
   */
  (_request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Robots-Tag", "noindex, nofollow");
    next();
  },
);
await app.init();

// Netlify binds the exported Node server to its assigned port.
export default /** @type {import("node:http").Server} */ (app.getHttpServer());
