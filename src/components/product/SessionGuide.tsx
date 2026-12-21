import { DisclosureSummary } from "./DisclosureSummary";
import type { ReactNode } from "react";
import type { SessionData } from "@/components/session/sessionTypes";
import { HintSettings } from "./SessionHints";

type Destination = "Players" | "Courts" | "Standings" | "Match history" | "Session settings";

interface GuideProps {
  session: SessionData;
  host: boolean;
  managePlayers: boolean;
  participant: boolean;
  lineup: boolean;
  readOnly: boolean;
  navigate: (destination: Destination) => void;
}

export function SessionGuide({ session, host, managePlayers, participant, lineup, readOnly, navigate }: GuideProps) {
  const active = session.status === "ACTIVE";
  const finished = session.status === "COMPLETED";
  const manual = host && !lineup && !finished;

  function question(title: string, answer: ReactNode, destination?: Destination) {
    return <details name="session-question">
      <DisclosureSummary>{title}</DisclosureSummary>
      <p>{answer}</p>
      {destination && <button type="button" className="text-button" onClick={() => navigate(destination)}>
        {destination} <span aria-hidden="true">→</span>
      </button>}
    </details>;
  }

  return <div className="session-guide">
    {!finished && (managePlayers || participant) && <section>
      <h3>Players</h3>
      {question("How do I skip one match?",
        <>Choose Skip next match from {managePlayers ? "the player’s" : "your"} ⋮ menu. It counts as one turn. {managePlayers ? "They rejoin" : "You rejoin"} the rotation automatically. Choose Cancel skip to undo it beforehand.</>,
        active ? "Players" : undefined)}
      {question("How do I take a longer break?",
        "Choose Pause, or Pause after game to finish the current match first. Open the same menu to cancel a planned break or resume from On break.",
        active ? "Players" : undefined)}
      {managePlayers && question("How do I add a late arrival?",
        "Choose Add players and find a club member. For a visitor, choose Add new player, then This session only.",
        active ? "Players" : undefined)}
      {managePlayers && session.poolsEnabled && question("How do I change a player’s group?",
        "Open the player’s menu, expand Player settings and choose their game group. Changes for someone on court apply after the match.",
        active ? "Players" : undefined)}
    </section>}

    {!finished && <section>
      <h3>Matches</h3>
      {question("Where do I see who’s playing?",
        active ? "Courts shows the current teams. Players shows who’s waiting, up next or taking a break."
          : "Once the host starts the session, Courts shows the teams and Players shows who’s waiting.",
        active ? "Courts" : undefined)}
      {manual && question("How do I pick the teams?",
        "On an open court choose Match options, then Manual. Pick the first pair, then their opponents. Create matches fills available courts automatically.",
        active ? "Courts" : undefined)}
      {manual && question("How do I change a lineup?",
        "Tap a name on court. Reshuffle without leaves them available. Sit out this game counts as their turn. Pause & clear game keeps them out until resumed. All three replace or clear the current game.",
        active ? "Courts" : undefined)}
      {manual && question("How do I queue the next match?",
        "When all courts are busy and four players are available, choose Queue next match. For automatic queuing, turn on Prepare the next game in Session settings.",
        "Session settings")}
    </section>}

    {!lineup && !finished && <section>
      <h3>Matchmaking</h3>
      {question("How are teams chosen?",
        "Balanced aims for even teams with some variety. Social favours new partners and opponents. Fewer available players can mean more repeats.")}
      {active && question("Why was this lineup chosen?",
        "Open the court’s ⋯ menu and choose Details to see the pairing information for a live match.",
        active ? "Courts" : undefined)}
      {session.pairingMode === "MIXED" && question("How do mixed pairs work?",
        "The app tries to pair players from opposite mixed-pairing groups. A player’s mixed-pairing level changes their group without changing their club rating.")}
    </section>}

    <section>
      <h3>Scores and ratings</h3>
      {active && (participant || managePlayers) && question("How do I record a result?",
        session.scoringFormat === "BEST_OF_THREE" ? "Enter the score for each game on the court. Complete the match when one team has won twice."
          : "Enter both scores on the court, tap Save score, then Confirm. A result waiting for approval is still pending.", "Courts")}
      {question("How do I read the standings?",
        "Pts are session points. Diff is points scored minus points conceded. MP counts matches played. W / L shows wins and losses.",
        active ? "Standings" : undefined)}
      {question("Do results change my club rating?",
        session.ratingMode === "UNRATED" || session.isTest
          ? "This session doesn’t change your club rating."
          : "In rated games, your result and the relative strength of the teams affect your club rating. Session points are separate.")}
      {question(managePlayers ? "How do I correct a result?" : "Where are earlier results?",
        managePlayers ? "Find the game in Match history. Open its ⋮ menu and choose Correct score when available."
          : "Match history lists earlier games and scores.", "Match history")}
    </section>

    <section>
      <h3>Session</h3>
      {host && !finished && question("How do I change the courts?",
        "In Session settings, open Courts to change the number of courts or edit their names. Save settings to apply the changes.", "Session settings")}
      {host && active && question("How do I finish?",
        "Save any scores you want to keep. Choose Finish session and review unfinished games before discarding them. Results open automatically.")}
      {question(finished ? "How do I save the standings?" : "How do I share this session?",
        finished ? "Tap Save standings as image, then choose Save Image if prompted." : "Open ⋯ at the top of the session and choose Share session.")}
    </section>
    {!readOnly && session.viewerUserId && <HintSettings userId={session.viewerUserId} />}
  </div>;
}
