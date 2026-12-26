import Image from "next/image";
import Link from "next/link";
export function GymEntryCard({
  onOpen,
  href = "/gym-lab",
}: {
  onOpen?: () => void;
  href?: string;
}) {
  return (
    <section className="hub-game hub-gym-game">
      <div className="hub-board-art hub-gym-art">
        <Image
          src="/gym/scarlett-shared.webp"
          loading="eager"
          fetchPriority="low"
          alt="Scarlett lifting Scrabble weights"
          width={180}
          height={180}
          unoptimized
        />
      </div>
      <div>
        <h2>Scrabble Gym</h2>
        <p>Practise on fresh boards with hints and coaching.</p>
      </div>
      <div className="hub-actions">
        {onOpen ? (
          <button className="button primary" onClick={onOpen}>
            Open Gym
          </button>
        ) : (
          <Link className="button primary" href={href}>
            Open Gym
          </Link>
        )}
      </div>
    </section>
  );
}
