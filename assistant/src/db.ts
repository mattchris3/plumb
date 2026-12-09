// The assistant's database connection. It uses the read-only login, never the owner's.
import "./env.js";
import pg from "pg";

pg.types.setTypeParser(1082, (v) => v);            // dates stay as "2026-12-05", no timezone shifting
pg.types.setTypeParser(1700, (v) => Number(v));    // numeric columns become numbers

const url = process.env.READER_DATABASE_URL;
if (!url) {
  throw new Error("READER_DATABASE_URL is not set. Run: python3 db/make_reader.py");
}

export const pool = new pg.Pool({ connectionString: url, max: 3 });
