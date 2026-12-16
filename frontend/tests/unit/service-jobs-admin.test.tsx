import { allowedNextStatuses } from "@/features/admin/components/service-jobs-admin";

describe("staff job status choices", () => {
  it("offers only legal next states and none for closed jobs", () => {
    expect(allowedNextStatuses("QUEUED")).toEqual([
      "QUEUED",
      "AWAITING_ACCESS",
      "IN_PROGRESS",
      "CANCELED",
    ]);
    expect(allowedNextStatuses("IN_PROGRESS")).toContain("DONE");
    expect(allowedNextStatuses("QUEUED")).not.toContain("DONE");
    expect(allowedNextStatuses("DONE")).toEqual(["DONE"]);
    expect(allowedNextStatuses("CANCELED")).toEqual(["CANCELED"]);
  });
});
