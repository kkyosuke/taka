import type { Metadata } from "next";
import { noIndexRobots } from "@/shared/seo";
import "./demo.css";

export const metadata: Metadata = {
  title: "TAKA MCP デモ | 質問に返信して作業を再開する",
  robots: noIndexRobots,
};

const recording = "/demo.mp4";

export default function Demo() {
  return (
    <article className="mcp-demo">
      <h1 id="demo-title">TAKA MCP デモ</h1>
      <p>返信を受けた AI が作業を再開するまで</p>
      <video
        aria-labelledby="demo-title"
        aria-describedby="demo-caption"
        controls
        playsInline
        preload="metadata"
        poster="/demo.webp"
        width={1600}
        height={900}
      >
        <source src={recording} type="video/mp4" />
        <source src="/demo.webm" type="video/webm" />
      </video>
      <div className="demo-caption">
        <p id="demo-caption">架空データでの実演 · 20秒 · 音声なし</p>
        <a href={recording}>MP4 を開く</a>
      </div>
      <details lang="en">
        <summary>English walkthrough</summary>
        <p>
          This silent video shows the TAKA side of an MCP workflow using sample
          data in a local environment.
        </p>
        <ol>
          <li>
            An AI agent asks whether a spring exhibition announcement is for an
            email or a poster.
          </li>
          <li>
            The user selects the suggested reply “Please write it for an email.”
          </li>
          <li>
            The user reviews and sends the reply. The question leaves the
            pending list.
          </li>
          <li>
            The agent resumes the same task and records progress on the email
            draft.
          </li>
        </ol>
      </details>
    </article>
  );
}
