import http from "node:http";
import argon2 from "argon2";
import mongoose from "mongoose";
import { env } from "./env.js";
import { app } from "./app.js";
import { PERMISSIONS, ROLE_PERMISSIONS } from "./lib/authz.js";
import { initSockets } from "./lib/sockets.js";
import { PermissionDef, RoleDef, Roles, User } from "./models.js";
import { startSweeper } from "./services/exam.js";

await mongoose.connect(env.MONGO_URI);

// Ensure baseline permissions, roles, and initial Super Admin exist (safe on free hosts without shell access)
if ((await RoleDef.countDocuments()) === 0) {
  for (const key of PERMISSIONS) {
    await PermissionDef.updateOne({ key }, { $set: { key, module: key.split(":")[0] } }, { upsert: true });
  }
  for (const role of Roles) {
    await RoleDef.updateOne({ name: role }, { $setOnInsert: { name: role, label: role.replace("_", " "), permissions: ROLE_PERMISSIONS[role] } }, { upsert: true });
  }
}
if (env.SEED_ADMIN_EMAIL && env.SEED_ADMIN_PASSWORD) {
  const email = env.SEED_ADMIN_EMAIL.toLowerCase();
  if (!(await User.exists({ email }))) {
    const passwordHash = await argon2.hash(env.SEED_ADMIN_PASSWORD, { type: argon2.argon2id });
    await User.create({ name: "Super Admin", email, role: "super_admin", passwordHash });
    console.log(`Initial super admin created: ${email}`);
  }
}

const server = http.createServer(app);
initSockets(server);
startSweeper();
server.listen(env.PORT, () => console.log(`API listening on :${env.PORT}`));
process.on("SIGTERM", () => server.close(() => mongoose.disconnect()));
