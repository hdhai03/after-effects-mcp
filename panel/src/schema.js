// Chuyển zod shape của tool sang JSON Schema (cho Claude API và MCP tools/list).
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";

export function toolJsonSchema(shape) {
  const js = zodToJsonSchema(z.object(shape), { $refStrategy: "none" });
  delete js.$schema;
  return js;
}

/** Kiểm tra + điền giá trị mặc định cho tham số tool (giống MCP SDK làm phía server). */
export function parseArgs(shape, args) {
  return z.object(shape).safeParse(args ?? {});
}

export function formatZodError(err) {
  return err.issues.map((i) => `${i.path.join(".") || "(args)"}: ${i.message}`).join("; ");
}
