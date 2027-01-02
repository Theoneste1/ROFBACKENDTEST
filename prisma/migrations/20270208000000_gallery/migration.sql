-- The Gallery (owner 2027-01-02): photos on the public Gallery page, added by Administrators.
ALTER TYPE "FilePurpose" ADD VALUE 'GALLERY_PHOTO';

CREATE TABLE "GalleryPhoto" (
    "id" TEXT NOT NULL,
    "fileId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "place" TEXT,
    "caption" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "GalleryPhoto_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "GalleryPhoto_fileId_key" ON "GalleryPhoto"("fileId");
CREATE INDEX "GalleryPhoto_year_sortOrder_idx" ON "GalleryPhoto"("year", "sortOrder");

ALTER TABLE "GalleryPhoto" ADD CONSTRAINT "GalleryPhoto_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "FileObject"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "GalleryPhoto" ADD CONSTRAINT "GalleryPhoto_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "GalleryPhoto" ADD CONSTRAINT "GalleryPhoto_text_lengths" CHECK (length("title") BETWEEN 2 AND 120 AND ("place" IS NULL OR length("place") <= 120) AND ("caption" IS NULL OR length("caption") <= 500));
ALTER TABLE "GalleryPhoto" ADD CONSTRAINT "GalleryPhoto_year_range" CHECK ("year" BETWEEN 2000 AND 2100);
