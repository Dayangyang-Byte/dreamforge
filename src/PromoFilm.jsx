import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Film, Play, Volume2, X } from "lucide-react";
import "./promo-film.css";

const copy = {
  zh: {
    eyebrow: "DreamForge · 产品短片",
    titleLead: "先看一支片，",
    titleAccent: "再开始创作。",
    lead: "28 秒认识梦境 AI：从一句想法到画面，再到视频。看看这个创作空间，能怎样接住你的灵感。",
    facts: ["28 秒", "720p", "带声音"],
    explore: "探索视频生成",
    play: "播放 DreamForge 产品短片",
    playCaption: "点击播放产品短片",
    sound: "带声音 · 约 28 秒",
    close: "返回封面",
    videoLabel: "DreamForge 产品宣传视频",
    factsLabel: "短片信息"
  },
  en: {
    eyebrow: "DreamForge · Product film",
    titleLead: "See it in motion,",
    titleAccent: "then make it yours.",
    lead: "Meet DreamForge in 28 seconds — from an idea to an image, and on to video. A quick look at what this studio can make possible.",
    facts: ["28 sec", "720p", "Sound on"],
    explore: "Explore video generation",
    play: "Play the DreamForge product film",
    playCaption: "Play the product film",
    sound: "With sound · about 28 sec",
    close: "Back to cover",
    videoLabel: "DreamForge product film",
    factsLabel: "Film details"
  }
};

export default function PromoFilm({ language = "zh" }) {
  const [playing, setPlaying] = useState(false);
  const videoRef = useRef(null);
  const text = copy[language] || copy.zh;

  useEffect(() => {
    if (!playing) return;
    const video = videoRef.current;
    if (video) {
      const attempt = video.play();
      if (attempt?.catch) attempt.catch(() => {});
    }
  }, [playing]);

  return (
    <section className="promo-film-section" aria-labelledby="promo-film-title">
      <div className="promo-film-shell">
        <div className="promo-film-copy">
          <span className="promo-film-eyebrow">
            <Film size={14} aria-hidden="true" />
            {text.eyebrow}
          </span>
          <h2 id="promo-film-title">
            {text.titleLead}
            <span>{text.titleAccent}</span>
          </h2>
          <p className="promo-film-lead">{text.lead}</p>
          <div className="promo-film-facts" aria-label={text.factsLabel}>
            {text.facts.map((fact) => (
              <span key={fact}>{fact}</span>
            ))}
          </div>
          <a className="promo-film-link" href="/video">
            {text.explore}
            <ArrowUpRight size={16} aria-hidden="true" />
          </a>
        </div>

        <div className={playing ? "promo-film-frame is-playing" : "promo-film-frame"}>
          {playing ? (
            <>
              <video
                ref={videoRef}
                className="promo-film-video"
                controls
                playsInline
                preload="metadata"
                poster="/media/dreamforge-promo-poster.jpg"
                aria-label={text.videoLabel}
              >
                <source src="/media/dreamforge-promo.mp4" type="video/mp4" />
              </video>
              <button
                className="promo-film-close"
                type="button"
                onClick={() => setPlaying(false)}
                aria-label={text.close}
                title={text.close}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </>
          ) : (
            <button
              className="promo-film-cover"
              type="button"
              onClick={() => setPlaying(true)}
              aria-label={text.play}
            >
              <img
                src="/media/dreamforge-promo-poster.jpg"
                alt=""
                width="1280"
                height="720"
                loading="lazy"
                decoding="async"
              />
              <span className="promo-film-shade" aria-hidden="true" />
              <span className="promo-film-play" aria-hidden="true">
                <Play size={28} fill="currentColor" />
              </span>
              <span className="promo-film-caption">
                <strong>{text.playCaption}</strong>
                <small>{text.sound}</small>
              </span>
              <span className="promo-film-badge">
                <Volume2 size={13} aria-hidden="true" />
                {text.facts[0]}
              </span>
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
