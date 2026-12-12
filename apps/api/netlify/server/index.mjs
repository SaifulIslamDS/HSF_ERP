// @ts-check
import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { ExpressAdapter } from "@nestjs/platform-express";
import { HealthModule } from "../../dist/modules/health/health.module.js";

const app = await NestFactory.create(HealthModule, new ExpressAdapter(), {
  logger: ["error", "warn"],
});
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
