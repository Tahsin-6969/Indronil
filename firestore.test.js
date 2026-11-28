const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const ALICE_UID = "alice_123";
const BOB_UID = "bob_456";

const [emulatorHost, emulatorPortStr] = (
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085"
).split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

before(async () => {
  const rules = fs.readFileSync("./firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: emulatorHost,
      port: emulatorPort,
    },
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  if (testEnv) {
    await testEnv.clearFirestore();
  }
});

test("Unauthenticated user: cannot read or write profiles, conversations, or messages", async () => {
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  const now = new Date(Date.now() - 1000);

  await assertFails(unauthDb.collection("users").doc(ALICE_UID).get());
  await assertFails(
    unauthDb.collection("users").doc(ALICE_UID).collection("conversations").get()
  );
  await assertFails(
    unauthDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("conversations")
      .doc("conv_1")
      .set({
        userId: ALICE_UID,
        title: "Unauthorized",
        language: "en",
        lastMessagePreview: "Hi",
        messageCount: 0,
        createdAt: now,
        updatedAt: now,
      })
  );
});

test("UserProfile: owner create & partial update succeed; shadow fields and cross-user fail", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const created = new Date(Date.now() - 10000);

  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).set({
      userId: ALICE_UID,
      displayName: "Operator Alice",
      preferredLanguage: "en",
      voiceAutoSpeak: true,
      continuousListening: false,
      speechRate: 1.0,
      createdAt: created,
      updatedAt: created,
    })
  );

  // Partial update mirroring Kotlin UserRepository
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).update({
      preferredLanguage: "bn",
      continuousListening: true,
      speechRate: 1.2,
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Reject immutable createdAt tamper
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).update({
      createdAt: new Date(Date.now() - 500),
      updatedAt: new Date(Date.now() - 500),
    })
  );

  // Reject invalid language
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).update({
      preferredLanguage: "fr",
      updatedAt: new Date(Date.now() - 500),
    })
  );

  // Reject shadow field
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).update({
      isAdmin: true,
      updatedAt: new Date(Date.now() - 500),
    })
  );

  // Cross-user read/write fails
  await assertFails(bobDb.collection("users").doc(ALICE_UID).get());
  await assertFails(
    bobDb.collection("users").doc(ALICE_UID).update({
      displayName: "Hacked",
      updatedAt: new Date(Date.now() - 500),
    })
  );
});

test("Conversations & Messages: Kotlin-aligned payloads and queries succeed; invalid/cross-user fail", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const created = new Date(Date.now() - 10000);

  const convRef = aliceDb
    .collection("users")
    .doc(ALICE_UID)
    .collection("conversations")
    .doc("conv_01");

  // Create conversation (no @DocumentId `id` key)
  await assertSucceeds(
    convRef.set({
      userId: ALICE_UID,
      title: "Orbital Diagnostics",
      language: "en",
      lastMessagePreview: "System check complete",
      messageCount: 0,
      createdAt: created,
      updatedAt: created,
    })
  );

  // Reject `@DocumentId` `id` key leakage
  await assertFails(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("conversations")
      .doc("conv_bad")
      .set({
        id: "conv_bad",
        userId: ALICE_UID,
        title: "Bad Doc",
        language: "en",
        lastMessagePreview: "",
        messageCount: 0,
        createdAt: created,
        updatedAt: created,
      })
  );

  // Create user message & assistant Bengali message
  const msg1Ref = convRef.collection("messages").doc("msg_01");
  await assertSucceeds(
    msg1Ref.set({
      userId: ALICE_UID,
      conversationId: "conv_01",
      role: "user",
      content: "Run diagnostics",
      language: "en",
      source: "voice",
      createdAt: new Date(Date.now() - 5000),
    })
  );

  const msg2Ref = convRef.collection("messages").doc("msg_02");
  await assertSucceeds(
    msg2Ref.set({
      userId: ALICE_UID,
      conversationId: "conv_01",
      role: "assistant",
      content: "সিস্টেম ডায়াগনস্টিকস সম্পন্ন হয়েছে।",
      language: "bn",
      source: "text",
      createdAt: new Date(Date.now() - 2000),
    })
  );

  // Update conversation metadata
  await assertSucceeds(
    convRef.update({
      title: "Orbital Diagnostics",
      language: "bn",
      lastMessagePreview: "সিস্টেম ডায়াগনস্টিকস সম্পন্ন হয়েছে।",
      messageCount: 2,
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Messages are immutable
  await assertFails(
    msg1Ref.update({
      content: "Tampered",
    })
  );

  // Tampered future timestamp fails
  await assertFails(
    convRef.collection("messages").doc("msg_future").set({
      userId: ALICE_UID,
      conversationId: "conv_01",
      role: "user",
      content: "Future",
      language: "en",
      source: "text",
      createdAt: new Date(Date.now() + 60000),
    })
  );

  // Kotlin queries succeed for owner
  await assertSucceeds(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("conversations")
      .orderBy("updatedAt", "desc")
      .get()
  );
  await assertSucceeds(
    convRef.collection("messages").orderBy("createdAt", "asc").get()
  );

  // Cross-user isolation
  await assertFails(
    bobDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("conversations")
      .get()
  );
  await assertFails(
    bobDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("conversations")
      .doc("conv_01")
      .collection("messages")
      .get()
  );
  await assertFails(
    bobDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("conversations")
      .doc("conv_01")
      .delete()
  );
});
