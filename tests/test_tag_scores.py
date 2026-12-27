"""A single valid rating must cover the entire script in smart mode."""
import unittest
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock, patch

import test_sent_body as runtime


class TagScoreTests(unittest.TestCase):
    def test_score_requires_a_complete_attribute_not_quoted_metadata(self):
        for attrs in (
            'note="other score=5 text"', "note='other score=5 text'", 'data-score="5"',
            'score="5', "score='5\"", 'score=5"', 'score="5"broken', 'score="5" x="',
            'score=5 score=1', 'score="4" SCORE=4', 'score score=3', 'score="" score=4',
            'score=0', 'score=6', 'score=4.0', 'score=1~5', 'score=05', 'score=true',
        ):
            with self.subTest(attrs=attrs):
                reply = runtime.parse_reply(f'正文<voice {attrs}>台词</voice>')
                self.assertEqual((reply.body, reply.script, reply.score), ("正文", "台词", None))

    def test_legacy_names_and_unrelated_attributes_survive_component_splits(self):
        for attr in ('SCORE = "2"', "score='2'", "sCore=2"):
            text = f"""正文<JP intent="request" note='nested score=5 here' {attr} mood="calm" >好</jp>"""
            for cut in range(1, len(text)):
                chain = NS(chain=[runtime.Plain(text[:cut]), runtime.Plain(text[cut:])])
                reply = runtime.ReplyDelivery._read_chain(chain)
                self.assertEqual((reply.body.replace(" ", ""), reply.script, reply.score),
                                 ("正文", "好", 2), (attr, cut))

    def test_only_nonempty_fragments_must_agree(self):
        for attrs, expected in (('score="4"', 4), ('score=1', None), ('score=5', None), ('', None)):
            part = f'<jp {attrs}>乙</jp>'
            for first, second in (('<voice score=4>甲</voice>', part), (part, '<voice score=4>甲</voice>')):
                reply = runtime.parse_reply(f'正文{first}<voice score="2">  </voice>{second}')
                self.assertEqual(reply.body, "正文")
                self.assertEqual(reply.script, "乙 甲" if first == part else "甲 乙")
                self.assertEqual(reply.score, expected)

    def test_long_attribute_lists_and_unclosed_values(self):
        attrs = ' extra="ignore score=5 here"' * 4000
        for tail, expected in ((' score="3"', 3), (' note="' + ' score=5 ' * 10000, None)):
            self.assertEqual(runtime.parse_reply(f"<voice{attrs}{tail}>好</voice>").score, expected)


class TagAdmissionTests(unittest.IsolatedAsyncioTestCase):
    async def test_both_tag_paths_share_one_decision_and_only_smart_needs_a_score(self):
        for tool_mode in (False, True):
            for smart, chance, sends in ((True, 100, 0), (False, 100, 1), (False, 0, 0)):
                with self.subTest(tool_mode=tool_mode, smart=smart, probability=chance):
                    plans, rhythm, prompts, _, delivery, event = runtime.ProductTests().stack(smart=smart)
                    plans.get_enable_advanced_tts.return_value = tool_mode
                    plans.get_speak_probability.return_value = chance
                    await prompts.inject_voice_prompt_scoped(event, NS(system_prompt="", extra_user_content_parts=[]))
                    raw = '正文<voice score="1">甲</voice><jp score=5>乙</jp>'
                    response = NS(completion_text=raw)
                    await delivery.strip_voice_tags_from_llm_response(event, response)
                    event.result = NS(chain=[runtime.Plain(response.completion_text)], result_content_type="llm")
                    with patch.object(runtime.delivery_module, "send_record", AsyncMock(return_value=True)) as send:
                        await delivery.handle_bilingual_tts(event)
                    self.assertEqual(event.result.chain, [runtime.Plain("正文")])
                    self.assertEqual(sum(rhythm.decisions.values()), 1)
                    self.assertEqual(send.await_count, sends)
                    self.assertEqual(delivery.synthesis.provider_audio.await_count, sends)
                    if sends:
                        self.assertEqual(delivery.synthesis.provider_audio.await_args.args[1], "甲 乙")
