CREATE TABLE `legal_acceptance` (
	`user_id` text NOT NULL,
	`kind` text NOT NULL,
	`version` integer NOT NULL,
	`accepted_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `kind`, `version`),
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`kind`,`version`) REFERENCES `legal_document`(`kind`,`version`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "legal_time" CHECK("legal_acceptance"."accepted_at" > 0)
);
--> statement-breakpoint
CREATE TABLE `legal_document` (
	`kind` text NOT NULL,
	`version` integer NOT NULL,
	`published_on` text NOT NULL,
	`summary` text NOT NULL,
	`body` text NOT NULL,
	PRIMARY KEY(`kind`, `version`),
	CONSTRAINT "legal_kind" CHECK("legal_document"."kind" in ('terms','privacy')),
	CONSTRAINT "legal_revision" CHECK(typeof("legal_document"."version")='integer' and "legal_document"."version">0 and length(trim("legal_document"."summary"))>0 and length(trim("legal_document"."body"))>0)
);

--> statement-breakpoint
CREATE TRIGGER legal_next BEFORE INSERT ON legal_document
WHEN NEW.version <> coalesce((SELECT max(version) FROM legal_document WHERE kind=NEW.kind),0)+1
BEGIN SELECT RAISE(ABORT,'invalid legal version'); END;
--> statement-breakpoint
CREATE TRIGGER legal_fixed BEFORE UPDATE ON legal_document
BEGIN SELECT RAISE(ABORT,'immutable legal document'); END;
--> statement-breakpoint
CREATE TRIGGER legal_keep BEFORE DELETE ON legal_document
BEGIN SELECT RAISE(ABORT,'immutable legal document'); END;
--> statement-breakpoint
CREATE TRIGGER acceptance_fixed BEFORE UPDATE ON legal_acceptance
BEGIN SELECT RAISE(ABORT,'immutable acceptance'); END;
--> statement-breakpoint
CREATE TRIGGER acceptance_keep BEFORE DELETE ON legal_acceptance
BEGIN SELECT RAISE(ABORT,'immutable acceptance'); END;
--> statement-breakpoint
CREATE TRIGGER acceptance_current BEFORE INSERT ON legal_acceptance
BEGIN
  SELECT CASE WHEN NEW.version IS NOT (SELECT max(version) FROM legal_document WHERE kind=NEW.kind)
    THEN RAISE(ABORT,'stale legal version') END;
  SELECT CASE WHEN EXISTS (SELECT 1 FROM legal_acceptance WHERE user_id=NEW.user_id AND kind=NEW.kind AND version=NEW.version)
    THEN RAISE(IGNORE) END;
END;
--> statement-breakpoint
INSERT INTO legal_document (kind,version,published_on,summary,body) VALUES
('terms',1,date('now','+9 hours'),'サービスの利用条件、AIへの権限付与、改定時の手続きを定めました。',
'第1条　適用と利用開始
この利用規約は、TAKA運営者（以下「運営者」）が提供するタスク管理サービス「TAKA」の利用条件を定めます。利用者は、本人確認後に本規約とプライバシーポリシーを確認し、両方に同意してからボードを利用できます。

第2条　アカウントの管理
利用者は、自分が管理するメールアドレスを登録し、端末、確認コード、パスキー、APIキーを安全に管理してください。不正利用のおそれがある場合は、該当する接続を解除し、速やかに運営者にご連絡ください。

第3条　AIとの連携
利用者がOAuthで許可したAIや、発行したAPIキーを持つAIは、ボード全体のタスク、報告、質問、返信、成果物のリンク、プロジェクト、定期予定を閲覧し、権限の範囲で登録・変更できます。プロジェクトタグは閲覧範囲を制限しません。連携先の規約とデータの取扱いを確認し、不要なOAuth接続とAPIキーはそれぞれAIエージェント管理から解除・失効してください。

第4条　タスクの実行と確認
定期予定の時刻はAIがタスクを引き受けられる時刻です。時刻どおりの開始や完了は保証されません。利用者はAIへの依頼内容、結果の正確性や安全性、第三者の権利への影響を確認してから成果を利用してください。

第5条　入力内容と権利
入力した内容の権利は利用者または元の権利者に帰属します。運営者はサービス提供、障害対応、安全確保に必要な範囲でこれを保存・処理します。第三者の情報は、TAKAへの保存と連携先への共有に必要な権限を確かめてから入力してください。

第6条　禁止事項
法令違反、他人へのなりすまし、権限のないデータの取得や改変、第三者の権利侵害、認証情報の不正利用、過度な負荷をかける行為、運営を妨害する行為を禁止します。

第7条　停止・終了と退会
運営者は、規約違反、不正利用、保守、障害などの際に必要な範囲で利用を制限できます。サービスを終了する場合は可能な限り事前にお知らせします。退会を希望する場合は下記窓口にお申し出ください。本人確認のうえ対応します。

第8条　責任の範囲
TAKAはベータ版であり、仕様変更や中断が発生することがあります。必要なデータは利用者ご自身でも保存してください。運営者は法令に従って責任を負います。消費者契約法その他の法令により認められる利用者の権利を本規約で制限することはありません。

第9条　改定と再同意
改定する場合は本文、版、日付、変更概要を掲載します。最新の利用規約とプライバシーポリシーに同意するまで、ボードと接続中のAIによる操作は停止します。再同意しても外部AIがすでに取得した情報や開始した作業には影響しません。同意しない場合はログアウトし、退会などを下記窓口にご相談ください。'),
('privacy',1,date('now','+9 hours'),'取得する情報、AIとの共有範囲、保存と削除の手続きを定めました。',
'1　運営者と利用目的
TAKA運営者は、本人確認、アカウントとタスクの管理、AIとの連携、通知の配信、同意の確認、不正利用の防止、障害対応、お問い合わせへの回答のために以下の情報を扱います。

2　アカウントと認証
メールアドレス、表示名、ユーザーID、ログイン日時、セッション情報、端末・ブラウザ情報、IPアドレスなどを扱います。認証のためCookieを利用し、メールで確認コードを送信します。パスキーを使用する場合は公開鍵や識別子を保存します。顔や指紋などの生体情報は端末で処理され、TAKAには送信されません。

3　利用内容と記録
プロジェクト、タスク本文、定期予定、報告、質問、返信、成果物のリンク、通知設定、AIの登録・接続情報を保存します。安全な運営のため、認証やAPIのエラー、運営者の操作を記録します。同意の証跡としてユーザーID、文書の種類、版、同意日時を保存します。

4　外部AIへの情報共有
利用者が接続を許可したAIサービスには、操作に応じてボード全体から取得した情報が渡ります。プロジェクトタグによる閲覧制限はありません。外部AIでの保存、学習への利用、国外での取扱いについては各提供者の方針をご確認ください。接続を解除しても連携先に渡った情報は自動では削除されません。

5　業務委託と第三者提供
Web配信、データ保存、メール送信などにCloudflareのサービスを利用します。処理に必要な情報が国外で取り扱われる場合があります。利用者が指示した連携、業務委託、法令で認められる場合を除き、本人の同意なく個人データを第三者に提供しません。

6　安全管理と保存期間
通信の暗号化、アクセス権限の制限、認証情報の保護に取り組みます。登録情報やタスクはサービスの提供に必要な期間保存します。退会後は法令上の義務、不正対策、紛争対応に必要な情報を除き、不要になった情報を削除します。同意履歴や監査記録は証跡として必要な期間保管します。

7　利用者の選択と請求
通知の設定やAI接続は設定画面で変更できます。ご本人の情報の開示、訂正、削除、利用停止、退会などのご希望は下記窓口からお知らせください。本人確認のうえ法令に従って対応します。お問い合わせには連絡先と相談内容を使用します。確認コードやAPIキーは送らないでください。

8　改定
改定時は本文、版、日付、変更概要を掲載します。改定した文書に同意するまでボードと接続中のAIによる操作を停止します。');
