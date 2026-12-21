import { S3Client, GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { env } from "../env.js";
// S3-compatible: works with AWS S3, Cloudflare R2, Backblaze B2, MinIO.
const enabled = !!(env.S3_BUCKET && env.S3_KEY && env.S3_SECRET);
const client = enabled ? new S3Client({ region: env.S3_REGION, endpoint: env.S3_ENDPOINT, forcePathStyle: !!env.S3_ENDPOINT, credentials: { accessKeyId: env.S3_KEY!, secretAccessKey: env.S3_SECRET! } }) : null;
export const storageEnabled = enabled;
export async function uploadUrl(key: string, contentType: string) {
  if (!client) return null;
  return getSignedUrl(client, new PutObjectCommand({ Bucket: env.S3_BUCKET!, Key: key, ContentType: contentType }), { expiresIn: 900 });
}
export async function downloadUrl(key: string, seconds = 3600) {
  if (!key) return null;
  if (/^https?:\/\//i.test(key) || key.startsWith("/api/")) return key;
  if (key.startsWith("local:")) return `/api/videos/materials/file/${encodeURIComponent(key.slice(6))}`;
  if (!client) return null;
  return getSignedUrl(client, new GetObjectCommand({ Bucket: env.S3_BUCKET!, Key: key }), { expiresIn: seconds });
}
export async function putObject(key: string, body: Buffer, contentType: string) {
  if (!client) return null;
  await client.send(new PutObjectCommand({ Bucket: env.S3_BUCKET!, Key: key, Body: body, ContentType: contentType }));
  return key;
}
