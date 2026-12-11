// import { gatewayResponse, logger } from "@/helpers/index.ts";
// import { db } from "@/services/db/drizzle.ts";
// import type { Request, Response } from "express";

// TODO profile settings would need a settings table too.
// export async function getSettings(req: Request, res: Response) {
//   try {
//     const settings = await db.select().from(settingsTable).execute();
//     req.log.info({});

//     logger.info("fetching settings", settings);

//     const response = gatewayResponse().success(200, settings, "Fetched settings");

//     return res.status(response.code).send(response);
//   } catch (err) {
//     logger.error("", err);

//     const response = gatewayResponse().error(500, Error("Unable to fetch settings"), "Unable to fetch settings");

//     return res.status(response.code).send(response);
//   }
// }
