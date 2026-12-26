"use client";
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { FamilyAccess } from "./FamilyAccess";
import { FamilyWelcome } from "./FamilyWelcome";

const FamilyWorkspace = dynamic(
  () => import("./FamilyWorkspace").then((m) => m.FamilyWorkspace),
  {
    loading: () => (
      <FamilyWelcome title="Welcome back." loading>
        <p className="family-access-status" role="status">
          Opening shared history…
        </p>
      </FamilyWelcome>
    ),
  },
);

export function FamilyApp({
  hubEnabled = false,
  gymEnabled = false,
}: {
  hubEnabled?: boolean;
  gymEnabled?: boolean;
}) {
  const path = usePathname();
  // The rollout flag changes the landing page. Direct routes retain access to
  // saved history; the repository flag separately gates every Crokinole write.
  const showHub = hubEnabled || path !== "/family";
  return (
    <FamilyAccess>
      {(user) => (
        <FamilyWorkspace
          key={user.id}
          user={user}
          hubEnabled={showHub}
          gymEnabled={gymEnabled}
        />
      )}
    </FamilyAccess>
  );
}
