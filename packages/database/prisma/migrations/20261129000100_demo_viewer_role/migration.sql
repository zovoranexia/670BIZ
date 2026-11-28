-- Role of the public, read-only shared demo account.
ALTER TYPE "RoleKey" ADD VALUE IF NOT EXISTS 'DEMO_VIEWER';
