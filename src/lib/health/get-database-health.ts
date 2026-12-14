import { pingDatabase } from "./database-check";
import { createHealthCheck, type HealthCheck } from "./health-check";

// One per function instance, so its remembered answer is shared by every request the instance serves.
const databaseHealth = createHealthCheck({ check: pingDatabase });

export const getDatabaseHealth = (): HealthCheck => databaseHealth;
