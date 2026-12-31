-- CreateTable
CREATE TABLE "SessionFees" (
    "sessionId" TEXT NOT NULL PRIMARY KEY,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "billJson" TEXT NOT NULL,
    CONSTRAINT "SessionFees_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "FeePreferences" (
    "userId" TEXT NOT NULL PRIMARY KEY,
    "defaultsJson" TEXT NOT NULL DEFAULT '{}',
    "instructions" TEXT NOT NULL DEFAULT '',
    "qrImage" TEXT,
    CONSTRAINT "FeePreferences_userId_fkey" FOREIGN KEY ("userId") REFERENCES "Account" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

