-- Sidebar Menu Management (owner 2026-12-06): the sidebar menus hidden for each role.
-- Additive: one new, empty table. No rows = every menu shows as before.

-- CreateTable
CREATE TABLE "SidebarMenuVisibility" (
    "role" "Role" NOT NULL,
    "menuHref" TEXT NOT NULL,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SidebarMenuVisibility_pkey" PRIMARY KEY ("role","menuHref")
);
