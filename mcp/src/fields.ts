import { z } from "zod";

export const id = z.string().trim().min(1).max(128);
export const title = z.string().max(160).trim().min(1);
