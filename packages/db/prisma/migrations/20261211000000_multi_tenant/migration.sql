-- Multi-loja (SaaS): organização = cliente pagante. Ver docs/multi-loja.md.
-- CreateEnum
CREATE TYPE "TenantStatus" AS ENUM ('TRIAL', 'ATIVA', 'INADIMPLENTE', 'SOMENTE_LEITURA', 'SUSPENSA', 'CANCELADA');

-- CreateEnum
CREATE TYPE "BrandStatus" AS ENUM ('RASCUNHO', 'PUBLICADA', 'ARQUIVADA');

-- CreateEnum
CREATE TYPE "DomainKind" AS ENUM ('SUBDOMINIO', 'PROPRIO');

-- CreateEnum
CREATE TYPE "SubscriptionStatus" AS ENUM ('TRIAL', 'ATIVA', 'ATRASADA', 'CANCELADA');

-- CreateEnum
CREATE TYPE "PlatformRole" AS ENUM ('NENHUM', 'ADMIN', 'AGENCIA', 'SUPORTE');

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "onboarding_step" TEXT,
ADD COLUMN     "slug" TEXT,
ADD COLUMN     "status" "TenantStatus" NOT NULL DEFAULT 'TRIAL';

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "platform_role" "PlatformRole" NOT NULL DEFAULT 'NENHUM';

-- AlterTable
ALTER TABLE "audit_log" ADD COLUMN     "organization_id" UUID,
ADD COLUMN     "via_agency" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "brand_themes" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "status" "BrandStatus" NOT NULL DEFAULT 'RASCUNHO',
    "version" INTEGER NOT NULL,
    "preset_key" TEXT,
    "input" JSONB NOT NULL,
    "display_name" TEXT NOT NULL,
    "tagline" TEXT,
    "logo_url" TEXT,
    "logo_square_url" TEXT,
    "logo_mono_url" TEXT,
    "banner_url" TEXT,
    "social_links" JSONB NOT NULL DEFAULT '{}',
    "edited_by_agency" BOOLEAN NOT NULL DEFAULT false,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published_at" TIMESTAMP(3),

    CONSTRAINT "brand_themes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant_domains" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "hostname" TEXT NOT NULL,
    "kind" "DomainKind" NOT NULL,
    "primary" BOOLEAN NOT NULL DEFAULT false,
    "verify_token" TEXT,
    "verified_at" TIMESTAMP(3),
    "tls_status" TEXT NOT NULL DEFAULT 'pendente',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_domains_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "plans" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "price_cents" INTEGER NOT NULL,
    "setup_cents" INTEGER NOT NULL DEFAULT 0,
    "limits" JSONB NOT NULL DEFAULT '{}',
    "features" JSONB NOT NULL DEFAULT '{}',
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subscriptions" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "status" "SubscriptionStatus" NOT NULL DEFAULT 'TRIAL',
    "gateway" TEXT NOT NULL,
    "external_id" TEXT,
    "trial_ends_at" TIMESTAMP(3),
    "current_period_end" TIMESTAMP(3),
    "setup_gift" BOOLEAN NOT NULL DEFAULT false,
    "discount_cents" INTEGER NOT NULL DEFAULT 0,
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_invoices" (
    "id" UUID NOT NULL,
    "subscription_id" UUID NOT NULL,
    "amount_cents" INTEGER NOT NULL,
    "due_date" DATE NOT NULL,
    "paid_at" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'aberta',
    "external_id" TEXT,
    "payment_url" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_credentials" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "store_id" UUID,
    "provider" TEXT NOT NULL,
    "label" TEXT,
    "ciphertext" BYTEA NOT NULL,
    "key_version" INTEGER NOT NULL,
    "hint" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ativa',
    "expires_at" TIMESTAMP(3),
    "last_used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rotated_at" TIMESTAMP(3),

    CONSTRAINT "integration_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agency_accesses" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "starts_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "revoked_at" TIMESTAMP(3),
    "granted_by_id" UUID,

    CONSTRAINT "agency_accesses_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "brand_themes_organization_id_status_idx" ON "brand_themes"("organization_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "brand_themes_organization_id_version_key" ON "brand_themes"("organization_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_domains_hostname_key" ON "tenant_domains"("hostname");

-- CreateIndex
CREATE UNIQUE INDEX "plans_key_key" ON "plans"("key");

-- CreateIndex
CREATE UNIQUE INDEX "subscriptions_organization_id_key" ON "subscriptions"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "platform_invoices_external_id_key" ON "platform_invoices"("external_id");

-- CreateIndex
CREATE UNIQUE INDEX "integration_credentials_organization_id_store_id_provider_key" ON "integration_credentials"("organization_id", "store_id", "provider");

-- CreateIndex
CREATE INDEX "agency_accesses_organization_id_expires_at_idx" ON "agency_accesses"("organization_id", "expires_at");

-- CreateIndex
-- Organizações já existentes ganham um subdomínio a partir do id; o dono troca na tela de marca.
UPDATE "organizations" SET "slug" = 'loja-' || substr(replace("id"::text, '-', ''), 1, 8) WHERE "slug" IS NULL;
ALTER TABLE "organizations" ALTER COLUMN "slug" SET NOT NULL;

CREATE UNIQUE INDEX "organizations_slug_key" ON "organizations"("slug");

-- AddForeignKey
ALTER TABLE "brand_themes" ADD CONSTRAINT "brand_themes_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_domains" ADD CONSTRAINT "tenant_domains_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform_invoices" ADD CONSTRAINT "platform_invoices_subscription_id_fkey" FOREIGN KEY ("subscription_id") REFERENCES "subscriptions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_credentials" ADD CONSTRAINT "integration_credentials_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agency_accesses" ADD CONSTRAINT "agency_accesses_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agency_accesses" ADD CONSTRAINT "agency_accesses_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

