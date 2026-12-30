import { NestFactory } from "@nestjs/core";
import { AppModule, validateAuthConfig } from "./app.js";

validateAuthConfig(process.env);
if (
  process.env.AUTH_MODE === "cognito" ||
  process.env.NODE_ENV === "production" ||
  process.env.AWS_LAMBDA_FUNCTION_NAME ||
  process.env.AWS_LAMBDA_RUNTIME_API ||
  process.env.AWS_EXECUTION_ENV?.startsWith("AWS_Lambda")
) {
  throw new Error("Production HTTP integration is not available");
}
const app = await NestFactory.create(AppModule);
app.enableShutdownHooks();
await app.listen(Number(process.env.PORT ?? 3000), "127.0.0.1");
