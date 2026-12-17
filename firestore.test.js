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
const ARISAN_ID = "arisan_keluarga_1";
const MEMBER_ID = "member_sari_1";
const PERIOD_ID = "period_1";
const PAYMENT_ID = `${PERIOD_ID}_${MEMBER_ID}`;
const TX_ID = "tx_kas_1";
const DRAW_ID = "draw_1";

const [emulatorHost, emulatorPortStr] = (process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085").split(":");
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

function pastDate(msOffset = 5000) {
  return new Date(Date.now() - msOffset);
}

async function seedArisanAndMemberAndPeriod(db, uid = ALICE_UID) {
  const ts = pastDate(10000);
  await db.collection("users").doc(uid).collection("arisans").doc(ARISAN_ID).set({
    userId: uid,
    name: "Arisan KSJZA",
    description: "Kegiatan Sarweh Jamaah Zainal Abidin",
    contributionAmount: 100000,
    kasAmount: 10000,
    frequency: "BULANAN",
    currentCycle: 1,
    currentPeriod: 1,
    createdAt: ts,
    updatedAt: ts,
  });

  await db
    .collection("users")
    .doc(uid)
    .collection("arisans")
    .doc(ARISAN_ID)
    .collection("members")
    .doc(MEMBER_ID)
    .set({
      userId: uid,
      arisanId: ARISAN_ID,
      name: "Ibu Sari",
      phone: "08123456789",
      hasWonInCycle: false,
      wonPeriod: 0,
      active: true,
      createdAt: ts,
      updatedAt: ts,
    });

  await db
    .collection("users")
    .doc(uid)
    .collection("arisans")
    .doc(ARISAN_ID)
    .collection("periods")
    .doc(PERIOD_ID)
    .set({
      userId: uid,
      arisanId: ARISAN_ID,
      periodNumber: 1,
      cycleNumber: 1,
      title: "Putaran #1",
      dueDateMillis: Date.now() + 86400000,
      contributionAmount: 100000,
      kasAmount: 10000,
      status: "OPEN",
      winnerMemberId: "",
      winnerName: "",
      createdAt: ts,
      updatedAt: ts,
    });
}

test("Unauthenticated user: denied all reads and writes", async () => {
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  await assertFails(unauthDb.collection("users").doc(ALICE_UID).get());
  await assertFails(unauthDb.collection("users").doc(ALICE_UID).collection("arisans").get());
  await assertFails(
    unauthDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("arisans")
      .doc(ARISAN_ID)
      .collection("kas_transactions")
      .get()
  );
});

test("Separate Arisan & Kas payments and Kas transactions succeed and enforce owner bounds", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const ts = pastDate(10000);

  await assertSucceeds(seedArisanAndMemberAndPeriod(aliceDb, ALICE_UID));

  const paymentRef = aliceDb
    .collection("users")
    .doc(ALICE_UID)
    .collection("arisans")
    .doc(ARISAN_ID)
    .collection("payments")
    .doc(PAYMENT_ID);

  // Create with arisan paid=true, kasPaid=false (independent)
  await assertSucceeds(
    paymentRef.set({
      userId: ALICE_UID,
      arisanId: ARISAN_ID,
      periodId: PERIOD_ID,
      memberId: MEMBER_ID,
      memberName: "Ibu Sari",
      amount: 100000,
      paid: true,
      kasAmount: 10000,
      kasPaid: false,
      createdAt: ts,
      updatedAt: ts,
    })
  );

  // Toggle kasPaid independently
  await assertSucceeds(
    paymentRef.update({
      kasPaid: true,
      kasAmount: 10000,
      memberName: "Ibu Sari",
      updatedAt: pastDate(2000),
    })
  );

  // Kas transaction create, update, list, delete
  const txRef = aliceDb
    .collection("users")
    .doc(ALICE_UID)
    .collection("arisans")
    .doc(ARISAN_ID)
    .collection("kas_transactions")
    .doc(TX_ID);

  await assertSucceeds(
    txRef.set({
      userId: ALICE_UID,
      arisanId: ARISAN_ID,
      type: "EXPENSE",
      title: "Konsumsi Sarweh",
      note: "Air mineral dan snack",
      amount: 50000,
      dateMillis: Date.now(),
      createdAt: ts,
      updatedAt: ts,
    })
  );

  await assertSucceeds(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("arisans")
      .doc(ARISAN_ID)
      .collection("kas_transactions")
      .get()
  );

  // Cross-user access denied
  await assertFails(
    bobDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("arisans")
      .doc(ARISAN_ID)
      .collection("kas_transactions")
      .get()
  );

  // Invalid kas transaction type denied
  await assertFails(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("arisans")
      .doc(ARISAN_ID)
      .collection("kas_transactions")
      .doc("tx_bad")
      .set({
        userId: ALICE_UID,
        arisanId: ARISAN_ID,
        type: "TRANSFER",
        title: "Invalid Type",
        note: "",
        amount: 10000,
        dateMillis: Date.now(),
        createdAt: ts,
        updatedAt: ts,
      })
  );

  await assertSucceeds(txRef.delete());
});

test("Atomic Draw: draw record immutable, period transitions OPEN -> DRAWN and locks terminally", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  await seedArisanAndMemberAndPeriod(aliceDb, ALICE_UID);

  const arisanRef = aliceDb.collection("users").doc(ALICE_UID).collection("arisans").doc(ARISAN_ID);
  const periodRef = arisanRef.collection("periods").doc(PERIOD_ID);
  const memberRef = arisanRef.collection("members").doc(MEMBER_ID);
  const drawRef = arisanRef.collection("draws").doc(DRAW_ID);

  const batch = aliceDb.batch();
  batch.set(drawRef, {
    userId: ALICE_UID,
    arisanId: ARISAN_ID,
    periodId: PERIOD_ID,
    periodNumber: 1,
    cycleNumber: 1,
    winnerMemberId: MEMBER_ID,
    winnerName: "Ibu Sari",
    prizeAmount: 100000,
    eligibleCount: 1,
    candidateSummary: "Ibu Sari",
    auditHash: "a1b2c3d4e5f678901234567890abcdef",
    drawnAt: pastDate(1000),
  });
  batch.update(memberRef, {
    hasWonInCycle: true,
    wonPeriod: 1,
    updatedAt: pastDate(1000),
  });
  batch.update(periodRef, {
    status: "DRAWN",
    winnerMemberId: MEMBER_ID,
    winnerName: "Ibu Sari",
    updatedAt: pastDate(1000),
  });
  batch.update(arisanRef, {
    currentPeriod: 2,
    updatedAt: pastDate(1000),
  });

  await assertSucceeds(batch.commit());
  await assertFails(periodRef.update({ winnerName: "Tampered", updatedAt: pastDate(500) }));
  await assertFails(drawRef.update({ winnerName: "Tampered" }));
  await assertFails(drawRef.delete());
});
