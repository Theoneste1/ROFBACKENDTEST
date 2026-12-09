-- AlterEnum
ALTER TYPE "FilePurpose" ADD VALUE IF NOT EXISTS 'EMAIL_ATTACHMENT';

-- AlterTable
ALTER TABLE "EmailJob" ADD COLUMN     "html" TEXT,
ADD COLUMN     "predefinedEmailId" TEXT;

-- CreateTable
CREATE TABLE "PredefinedEmail" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PredefinedEmail_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PredefinedEmailAttachment" (
    "id" TEXT NOT NULL,
    "emailId" TEXT NOT NULL,
    "fileId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PredefinedEmailAttachment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailJobAttachment" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "fileId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "EmailJobAttachment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PredefinedEmail_isActive_idx" ON "PredefinedEmail"("isActive");

-- CreateIndex
CREATE INDEX "PredefinedEmailAttachment_fileId_idx" ON "PredefinedEmailAttachment"("fileId");

-- CreateIndex
CREATE UNIQUE INDEX "PredefinedEmailAttachment_emailId_fileId_key" ON "PredefinedEmailAttachment"("emailId", "fileId");

-- CreateIndex
CREATE INDEX "EmailJobAttachment_fileId_idx" ON "EmailJobAttachment"("fileId");

-- CreateIndex
CREATE UNIQUE INDEX "EmailJobAttachment_jobId_fileId_key" ON "EmailJobAttachment"("jobId", "fileId");

-- AddForeignKey
ALTER TABLE "EmailJob" ADD CONSTRAINT "EmailJob_predefinedEmailId_fkey" FOREIGN KEY ("predefinedEmailId") REFERENCES "PredefinedEmail"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PredefinedEmailAttachment" ADD CONSTRAINT "PredefinedEmailAttachment_emailId_fkey" FOREIGN KEY ("emailId") REFERENCES "PredefinedEmail"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PredefinedEmailAttachment" ADD CONSTRAINT "PredefinedEmailAttachment_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "FileObject"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailJobAttachment" ADD CONSTRAINT "EmailJobAttachment_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "EmailJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailJobAttachment" ADD CONSTRAINT "EmailJobAttachment_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "FileObject"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Owner 2026-12-09: the first predefined e-mail, the ROC 2027 Q&A (Administrators can edit it in the LMS).
INSERT INTO "PredefinedEmail" ("id", "name", "subject", "body", "isActive", "updatedAt")
VALUES (gen_random_uuid()::text, 'ROC 2027 Q&A', 'Rwanda Olympiad Competition 2027: questions and answers', $qa$# Rwanda Olympiad Competition 2027 Q&A

The Rwanda Olympiad Competition (ROC) is the competition of the Rwanda Olympiad Foundation aimed at identifying and nurturing talented students across Rwanda through mathematics problem-solving and other Olympiad-related disciplines.

This document provides answers to frequently asked questions about the Rwanda Olympiad Competition 2027. It is designed to serve as a reference guide for teachers, school representatives, students, parents, and other stakeholders who wish to understand the competition, its objectives, registration procedures, categories, examination structure, important dates, and available support.

It also provides guidance on the roles and responsibilities of participating schools and teachers, the administration of examinations, submission of students' answer sheets, and the communication channels available for technical and general inquiries.

For any questions or matters not addressed in this document, please refer to the designated Rwanda Olympiad Foundation contacts provided below.

---

## 1. What is the purpose of ROC 2027?

ROC is the competition that aims to find high-potential students who will take part in further training in problem solving, and among them become the future EAMO, PAMO, IMO, IPhO, IOI and other Rwanda teams. Some students will be selected to represent Rwanda in international Olympiad competitions. For the rest, it will improve their problem-solving skills, which enhances their performance in national and international exams.

## 2. Which students should attend the competition? Are all students from S1 to S5?

The students who should attend the competition are in **3 categories**:

| Category | Levels |
|---|---|
| Primary (PROC) | All P4, P5, P6 |
| Junior (JROC) | All S1, S2, S3, regardless of boarding or day school |
| Senior (SROC) | S4, S5, L3, L4: all possible combinations, trades, all TVETs, TTC |

## 3. How many rounds are there, and how are they done?

Each category has three rounds, and the brightest stars from each round will advance to the next round based on their performance in the previous round.

## 4. Can you tell us the round dates and the question structure?

**Juniors and Seniors Rwanda Olympiad Competition**

| Date | Event | Format | Place |
|---|---|---|---|
| 15 January 2027 | ROC Round 1 | Multiple choice questions | School |
| 12 February 2027 | ROC Round 2 | Multiple choice questions | School |
| 21 May 2027 | ROC Round 3 | Open questions | 2 centres in each province |

## 5. How does my school register for the competition?

Every school that wants to take part in the competition should register using this link:
https://lms.rwandaolympiadfoundation.org/competitions/register

## 6. How many students should take part in the competition?

The teacher chooses the number of students who will represent the school — any number. We encourage teachers to give the opportunity to as many students as possible.

## 7. Rounds 1 and 2 are at the school level. How are the exams done at the school?

The teacher who will invigilate the exams is chosen by the school during registration. This teacher organises the test and submits it on the Telegram bot called **CompetitionGradingBot**. Teachers who do not know how to use the bot can watch this video:
https://www.youtube.com/watch?v=FGxl0inSFE8&t=512s

> Watch the video above to learn how to submit the students' answer sheets.

## 8. Are there instructions on how to use the bot, or on what the answer sheet should look like?

Yes. The instructions on how to use the bot are here:
https://www.youtube.com/watch?v=keymoaydpe0&t=2s

> Watch the video above to see how the answer sheet should look.

## 9. Is there any support for the schools taking part in ROC 2027?

The Rwanda Olympiad Foundation will help the schools pay for the papers used.

## 10. Is there any support for the teachers who assist with ROC 2027?

The Rwanda Olympiad Foundation will support teachers with communication-related expenses, and transport assistance will be provided during Round 3. Communication fees will be reimbursed, while transport assistance will be paid at the time of the exams.

## 11. Last year, some schools did not get money, and we do not know why.

We are aware that certain schools did not receive their reimbursement because of inaccurate bank account information. Some submitted accounts were incorrect, which led to bounced transactions and made it difficult to know which accounts received the funds and which did not. We are working hard to eliminate errors in the bank details submission process.

To improve accuracy, we urge teachers to double-check the information before submitting it.

## 12. I have not registered yet. Where is the link?

You can register using this link:
https://lms.rwandaolympiadfoundation.org/competitions/register

## 13. Who can I contact if I have a technical problem with the bot?

For technical questions, contact this support number on WhatsApp: **+250 780 850 611**

## 14. Who can I contact with questions about ROC? (It is for students from P4 to S5.)

For more information about ROC, contact **Obed Nsanzimfura** at obed.nsanzimfura@aims.ac.rw, **+250 780 215 438**.

## 15. Teachers' communication groups

All teachers assisting their schools should join the Mathematics Teachers WhatsApp group and the Mathematics Teachers Telegram group:

1. Join the teachers' WhatsApp group: https://chat.whatsapp.com/EGRFTuL9AnAIWlZlbu82VI
2. Join the teachers' Telegram group: https://t.me/+zjK4A3JMOhc5MTI8

## 16. After the test, how do I submit the students' answer sheets?

Use **CompetitionGradingBot** to submit all the papers.

## 17. What is the difference between JRMC, RMC, ROC and POC?

They are similar competitions; only the name changed.

## 18. What are the competitions and dates for the Physics and Informatics Olympiads?

We will inform you in due course.$qa$, true, CURRENT_TIMESTAMP);
