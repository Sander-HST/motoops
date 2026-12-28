import { NestFactory } from "@nestjs/core";
import { GraphQLSchemaHost } from "@nestjs/graphql";
import { printSchema } from "graphql";
import { AppModule, validateAuthConfig } from "./app.js";

validateAuthConfig(process.env);
const app = await NestFactory.create(AppModule, { logger: false });
await app.init();
console.log(printSchema(app.get(GraphQLSchemaHost).schema));
await app.close();
