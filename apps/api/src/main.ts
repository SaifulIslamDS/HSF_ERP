import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module.js";
import { createHostedComModule } from "./hosted/module.js";

/**
 * The health-only application is unchanged. The institutional read-only pilot
 * module is registered only when the complete server contract validates.
 */
async function bootstrap(): Promise<void> {
  const hosted = createHostedComModule();
  const app = await NestFactory.create(
    hosted ? { module: AppModule, imports: [hosted] } : AppModule,
  );

  app.setGlobalPrefix("api/v1");
  app.enableCors({
    origin:
      (hosted ? process.env.HSF_COM_WEB_ORIGIN : process.env.WEB_ORIGIN) ?? "http://localhost:3000",
    credentials: true,
  });
  app.enableShutdownHooks();

  if (hosted) Logger.log("Institutional read-only pilot module registered", "Bootstrap");

  const port = Number(process.env.API_PORT ?? 4000);
  await app.listen(port);
}

void bootstrap();
