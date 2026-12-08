// Product photos. The browser shrinks each picture (max ~1200 px, JPEG) before upload, so they stay small
// enough to keep in the database: no separate file storage to set up or pay for.
import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { productPhotos, products } from "@/db/schema";
import { InventoryError } from "@/lib/errors";

export const MAX_PHOTOS = 8;
export const MAX_PHOTO_BYTES = 1_500_000;
const TYPES = ["image/jpeg", "image/png", "image/webp"];

/** Checks the first bytes, not only the declared type: only real JPEG, PNG or WebP images are kept. */
function sniff(b: Buffer) {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.subarray(0, 4).toString("ascii") === "RIFF" && b.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  return null;
}

export async function addPhoto(productId: number, data: Buffer, userId: number) {
  if (data.length === 0) throw new InventoryError("Elige una foto.");
  if (data.length > MAX_PHOTO_BYTES) throw new InventoryError("La foto es muy pesada (máximo 1,5 MB).");
  const mime = sniff(data);
  if (!mime || !TYPES.includes(mime)) throw new InventoryError("Solo se aceptan fotos JPG, PNG o WebP.");
  return db.transaction(async (tx) => {
    const [p] = await tx.select({ id: products.id }).from(products).where(eq(products.id, productId)).for("update");
    if (!p) throw new InventoryError("Producto no encontrado.");
    const [{ n, max }] = await tx.select({ n: sql<number>`count(*)::int`, max: sql<number>`coalesce(max(${productPhotos.sortOrder}), -1)::int` })
      .from(productPhotos).where(eq(productPhotos.productId, productId));
    if (n >= MAX_PHOTOS) throw new InventoryError(`Máximo ${MAX_PHOTOS} fotos por producto.`);
    const [r] = await tx.insert(productPhotos).values({ productId, data, mime, bytes: data.length, sortOrder: max + 1, createdBy: userId }).returning({ id: productPhotos.id });
    return r.id;
  });
}

export async function deletePhoto(productId: number, photoId: number) {
  await db.delete(productPhotos).where(and(eq(productPhotos.id, photoId), eq(productPhotos.productId, productId)));
}

/** Makes a photo the main one (shown in lists and on the scanner). */
export async function makeMainPhoto(productId: number, photoId: number) {
  await db.transaction(async (tx) => {
    const [{ min }] = await tx.select({ min: sql<number>`coalesce(min(${productPhotos.sortOrder}), 0)::int` }).from(productPhotos).where(eq(productPhotos.productId, productId));
    await tx.update(productPhotos).set({ sortOrder: min - 1 }).where(and(eq(productPhotos.id, photoId), eq(productPhotos.productId, productId)));
  });
}

export const photoIds = (productId: number) =>
  db.select({ id: productPhotos.id }).from(productPhotos).where(eq(productPhotos.productId, productId)).orderBy(asc(productPhotos.sortOrder), asc(productPhotos.id)).then((r) => r.map((x) => x.id));

/** productId → id of its main photo. */
export async function mainPhotos(productIds?: number[]) {
  if (productIds && productIds.length === 0) return new Map<number, number>();
  const rows = await db.execute<{ product_id: number; id: number }>(sql`
    select distinct on (product_id) product_id, id from ${productPhotos}
    ${productIds ? sql`where product_id in ${productIds}` : sql``}
    order by product_id, sort_order, id`);
  return new Map(rows.map((r) => [r.product_id, r.id]));
}

export async function getPhoto(id: number) {
  const [p] = await db.select({ data: productPhotos.data, mime: productPhotos.mime, productId: productPhotos.productId }).from(productPhotos).where(eq(productPhotos.id, id));
  return p ?? null;
}

