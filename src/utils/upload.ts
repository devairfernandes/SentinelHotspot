import fs from 'node:fs';
import path from 'node:path';
import { FastifyRequest } from 'fastify';

const ALLOWED_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg']);

export async function parseMultipartOrBody(
  request: FastifyRequest,
  slugHint = 'tenant',
): Promise<{ fields: Record<string, string>; uploadedLogoUrl?: string }> {
  if (!request.isMultipart()) {
    return {
      fields: (request.body ?? {}) as Record<string, string>,
    };
  }

  const fields: Record<string, string> = {};
  let uploadedLogoUrl: string | undefined;

  for await (const part of request.parts()) {
    if (part.type === 'file') {
      const buf = await part.toBuffer();
      if (part.filename && buf.length > 0) {
        const ext = path.extname(part.filename).toLowerCase();
        if (ALLOWED_EXTS.has(ext)) {
          const safeSlug = slugHint.replace(/[^a-z0-9-]/gi, '').toLowerCase() || 'logo';
          const fileName = `${safeSlug}-${Date.now()}${ext}`;
          const targetDir = path.resolve(process.cwd(), 'Imagens', 'tenants');
          if (!fs.existsSync(targetDir)) {
            fs.mkdirSync(targetDir, { recursive: true });
          }
          fs.writeFileSync(path.join(targetDir, fileName), buf);
          uploadedLogoUrl = `/imagens/tenants/${fileName}`;
        }
      }
    } else {
      fields[part.fieldname] = String(part.value ?? '');
    }
  }

  return { fields, uploadedLogoUrl };
}
