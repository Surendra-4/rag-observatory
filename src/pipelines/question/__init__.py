"""
What a pipeline does to a question before it searches.

* :mod:`~src.pipelines.question.rules`     by rules: cleaning it up, writing abbreviations out, whether and where to search
* :mod:`~src.pipelines.question.rephrase`  one call to the chat model for all else: other wordings, an imagined answer, a
  wider question, its parts, and whether it needs a search
* :mod:`~src.pipelines.question.language`  whether what came back is in the language of the question
"""
