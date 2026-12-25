export default {
  files: {
    "authOptions": "src/lib/auth-options.ts",
    "domainMigrate": "scripts/domain.ts",
  },
  cases: [
    ["authOptions", "PRAGMA busy_timeout=15000;", "PRAGMA busy_timeout=0;"],
    ["domainMigrate", "db.location() === null &&", "true &&"],
    ["domainMigrate", "createHash(\"sha256\").update(db.serialize()).digest(\"base64\")", "\"constant\""],
  ],
};
