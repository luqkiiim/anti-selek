"use client";

import type { ClubPageMember } from "@/components/club/clubTypes";
import { isClubAdminRole, isClubOperatorRole } from "@/lib/clubRoles";
import { Avatar, Sheet } from "./Primitives";

export function ClubMembersSheet({
  members,
  open,
  onClose,
  onAdd,
}: {
  members: Pick<ClubPageMember, "id" | "name" | "avatarUrl" | "role">[];
  open: boolean;
  onClose: () => void;
  onAdd?: () => void;
}) {
  const sortedMembers = [...members].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
  );

  return (
    <Sheet open={open} title="Members" onClose={onClose}>
      {onAdd && <button className="primary full" type="button" onClick={onAdd}>Add players</button>}
      {sortedMembers.length ? (
        <ul className="club-members-list">
          {sortedMembers.map((member) => (
            <li key={member.id}>
              <Avatar name={member.name} url={member.avatarUrl} />
              <strong>{member.name}</strong>
              {isClubOperatorRole(member.role) && (
                <span className="pill">{isClubAdminRole(member.role) ? "Admin" : "Staff"}</span>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">No players yet.</p>
      )}
    </Sheet>
  );
}
