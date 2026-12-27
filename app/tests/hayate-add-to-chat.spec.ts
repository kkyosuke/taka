import { expect, test } from "@playwright/test";
import { seedDisplay } from "./contrast";
import { openHayate } from "./hayate-quick";
import { call, stubHayate } from "./hayate-provider";
import { capture, setup } from "./workflow";

test.use({ hasTouch: true });
for (const width of [390, 320, 1280]) {
  test("チャットに追加して解除しても入力・送信・対象が混ざらない " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const { api } = await setup(page, "add-chat-" + width);
    await api("", { title: "展示会の会場を確認" }, 201);
    await api("", { title: "案内状の文面を準備" }, 201);
    const sent = await stubHayate(page, () => call("search_tasks", {}));
    await seedDisplay(page, width === 320 ? { theme:"dark", textSize:"largest" } : { theme:"light" });
    if (width === 320) await page.emulateMedia({ reducedMotion:"reduce" });
    await page.goto("/app#todo");
    const chat = await openHayate(page, false);
    const field = chat.locator(".ask-message textarea");
    await field.fill("一覧");
    await field.press("Control+Enter");
    const add = (n:number) => chat.getByRole("button", { name:"タスク #" + n + " をチャットに追加", exact:true });
    const remove = (n:number) => chat.getByRole("button", { name:"タスク #" + n + " は追加済み、チャットから解除", exact:true });
    const chips = chat.locator(".hayate-context-inline [data-pinned]");
    const feedback = chat.getByRole("status").and(chat.locator(".hayate-pick-feedback"));
    await expect(add(1)).toBeVisible();
    await field.fill("日程について相談したい");
    await field.blur();
    await field.evaluate(el => el.addEventListener("focus", () => el.dataset.autoFocused = "yes"));
    const icon = chat.locator('.hayate-pick-row').filter({ hasText:"展示会の会場を確認" }).locator('button.hayate-pick svg[aria-hidden="true"]');
    await expect(add(1)).toHaveText("");
    await expect(add(1)).toHaveAttribute("title", "チャットに追加");
    await expect(icon.locator(".pick-add")).toBeVisible();
    await expect(icon.locator(".pick-check")).toBeHidden();
    await capture(page, "add-" + width);
    const size = await add(1).boundingBox();
    expect(size!.width).toBeGreaterThanOrEqual(44);
    expect(size!.height).toBeGreaterThanOrEqual(44);
    const checkInside = async () => {
      const geometry = await icon.evaluate(svg => {
        const button = svg.closest("button")!;
        const link = button.previousElementSibling!;
        const row = button.parentElement!.getBoundingClientRect();
        const card = link.getBoundingClientRect(), hit = button.getBoundingClientRect();
        const at = (x:number,y:number) => document.elementFromPoint(x,y);
        return {
          width:card.width, rightGap:row.right-card.right, leftGap:card.left-row.left,
          inset:card.right-hit.right, hit:[hit.width,hit.height],
          inside:hit.top >= card.top && hit.bottom <= card.bottom && hit.left >= card.left,
          clear:[...link.children].every(el => el.getBoundingClientRect().right <= hit.left),
          buttonHit:button.contains(at(hit.left+3,hit.top+hit.height/2)),
          detailHit:link.contains(at(hit.left-4,hit.top+hit.height/2)),
        };
      });
      expect(geometry).toMatchObject({rightGap:0,leftGap:0,inside:true,clear:true,buttonHit:true,detailHit:true});
      expect(geometry.inset).toBeGreaterThanOrEqual(4);
      expect(geometry.inset).toBeLessThanOrEqual(12);
      return geometry;
    };
    const before = await checkInside();
    if (width <= 800) {
      const card = chat.locator("a.hayate-result").filter({ hasText:"展示会の会場を確認" });
      const session = await page.context().newCDPSession(page);
      const swipe = async (dx:number, dy=0, finish:"touchEnd"|"touchCancel"="touchEnd", multi=false) => {
        const box = (await card.boundingBox())!;
        const x = Math.round(box.x + box.width / 2), y = Math.round(box.y + box.height / 2);
        const point = { x:x+dx, y:y+dy, id:0 };
        await session.send("Input.dispatchTouchEvent", {type:"touchStart",touchPoints:[{x,y,id:0}]});
        for (let i=1; i<=6; i++) {
          await session.send("Input.dispatchTouchEvent", {type:"touchMove",touchPoints:[{x:x+dx*i/6,y:y+dy*i/6,id:0}]});
        }
        if (dx === 90 && finish === "touchCancel") {
          await expect(card).toHaveAttribute("data-flick","add");
          const row = card.locator("..");
          if (width === 320) await expect(row).toHaveCSS("translate","none");
          else await expect(row).toHaveCSS("translate","4px");
          await capture(page,"flick-" + width);
        }
        if (multi) await session.send("Input.dispatchTouchEvent", {type:"touchStart",touchPoints:[point,{x:70,y,id:1}]});
        await session.send("Input.dispatchTouchEvent", {type:finish,touchPoints:[]});
        await expect(chat.locator(".hayate-workspace[open]")).toHaveCount(0);
        await expect(card).not.toHaveAttribute("data-flick", /.+/);
      };
      // The row is normally inset from the OS back zone. Exercise that guard directly.
      await card.evaluate(el => {
        for (const type of ["pointerdown","pointermove","pointerup"]) {
          el.dispatchEvent(new PointerEvent(type, { bubbles:true, pointerType:"touch", isPrimary:true,
            clientX:type === "pointerdown" ? 18 : 118, clientY:240 }));
        }
      });
      await expect(chips).toHaveCount(0);
      await swipe(15,-85);
      await swipe(40);
      await card.evaluate(el => getSelection()?.selectAllChildren(el.querySelector("strong")!));
      await swipe(90);
      await expect(chips).toHaveCount(0);
      await page.evaluate(() => getSelection()?.removeAllRanges());
      await swipe(90,0,"touchCancel");
      await swipe(90,0,"touchEnd",true);
      await swipe(-90);
      await expect(chips).toHaveCount(0);
      await swipe(90);
      await expect(chips).toHaveCount(1);
      await expect(feedback).toHaveText("タスク #1 をチャットに追加しました");
      await swipe(90);
      await expect(chips).toHaveCount(1);
      await swipe(-90);
      await expect(chips).toHaveCount(0);
      await expect(feedback).toHaveText("タスク #1 をチャットから解除しました");
      // Chromium can consume a tap to stop a fast native fling without
      // dispatching click. Model a distinct tap after the gesture settles.
      await page.waitForTimeout(450);
      await session.detach();
    }
    if (width === 1280) await add(1).click();
    else await add(1).tap();
    await expect(feedback).toHaveText("タスク #1 をチャットに追加しました");
    await expect(chips).toHaveCount(1);
    await expect(chips).toContainText("展示会の会場を確認");
    await expect(chips).toContainText("相談中");
    await expect(remove(1)).toHaveAttribute("aria-pressed","true");
    await expect(remove(1)).toHaveText("");
    await expect(remove(1)).toHaveAttribute("title", "チャットから解除");
    await expect(icon.locator(".pick-add")).toBeHidden();
    await expect(icon.locator(".pick-check")).toBeVisible();
    const after = await remove(1).boundingBox();
    expect(after!.width).toBe(size!.width);
    expect(after!.height).toBe(size!.height);
    expect(await checkInside()).toEqual(before);
    console.log("card geometry",width,JSON.stringify(before));
    await expect.poll(() => chips.evaluate(el => !el.classList.contains("is-entering"))).toBe(true);
    await capture(page, "added-" + width);
    await add(2).press("Enter");
    await expect(chips).toHaveCount(2);
    await chips.first().locator(".hayate-ctx-remove").tap();
    await expect(chips).toHaveCount(1);
    await expect(add(2)).toHaveAttribute("aria-pressed","false");
    await remove(1).press("Space");
    await expect(feedback).toHaveText("タスク #1 をチャットから解除しました");
    await expect(chips).toHaveCount(0);
    await expect(icon.locator(".pick-add")).toBeVisible();
    await expect(add(1)).toHaveAttribute("title", "チャットに追加");
    await add(1).click({ clickCount:3 });
    await expect(chips).toHaveCount(1);
    await expect(chips).toContainText("展示会の会場を確認");
    await expect(field).not.toHaveAttribute("data-auto-focused","yes");
    await expect(field).toHaveValue("日程について相談したい");
    expect(await chat.evaluate(el => el.scrollWidth <= el.clientWidth && [...el.querySelectorAll(".hayate-pick-row, .hayate-pick")].every(row => row.scrollWidth <= row.clientWidth))).toBe(true);
    expect(sent).toHaveLength(1);
    const detail = chat.locator("a.hayate-result").filter({ hasText:"展示会の会場を確認" });
    if (width === 1280) await detail.click();
    else await detail.tap();
    await expect(chat.locator(".hayate-workspace[open]")).toBeVisible();
    await page.unrouteAll({behavior:"wait"});
  });
}

test("短い画面でカードから会話を縦スクロールしても追加せず次のタップは有効", async ({ page }) => {
  await page.setViewportSize({width:390,height:480});
  const { api } = await setup(page, "chat-scroll");
  for (let i=1; i<=5; i++) await api("", { title:"展示会の準備 " + i }, 201);
  const sent = await stubHayate(page, () => call("search_tasks", {}));
  await page.goto("/app#todo");
  const chat = await openHayate(page, false);
  const field = chat.locator(".ask-message textarea");
  await field.fill("一覧");
  await field.press("Control+Enter");
  const history = chat.locator("section[aria-label=会話の履歴]");
  const row = chat.locator(".hayate-pick-row").nth(2);
  const card = row.locator("a.hayate-result");
  await expect(card).toBeVisible();
  await card.evaluate(el => el.scrollIntoView({block:"center",behavior:"instant"}));
  const top = await history.evaluate(el => {
    el.addEventListener("scrollend", () => el.setAttribute("data-settled","yes"), {once:true});
    return el.scrollTop;
  });
  const box = (await card.boundingBox())!;
  const session = await page.context().newCDPSession(page);
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  for (let i=0;i<=8;i++) {
    await session.send("Input.dispatchTouchEvent",{type:i ? "touchMove":"touchStart",touchPoints:[{x:x+i,y:y-i*9}]});
  }
  await session.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
  await expect.poll(() => history.evaluate(el => el.scrollTop)).toBeGreaterThan(top);
  await expect(chat.locator(".hayate-workspace[open], .hayate-context-inline [data-pinned]")).toHaveCount(0);
  await expect(history).toHaveAttribute("data-settled","yes");
  await row.locator(".hayate-pick").tap();
  await expect(chat.locator(".hayate-context-inline [data-pinned]")).toHaveCount(1);
  expect(sent).toHaveLength(1);
  await session.detach();
  await page.unrouteAll({behavior:"wait"});
});
