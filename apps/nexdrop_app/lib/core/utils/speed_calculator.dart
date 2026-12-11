class _Sample {
  final int timeMs;
  final int bytes;
  _Sample(this.timeMs, this.bytes);
}

/// Rolling window transfer speed & ETA estimator matching the web implementation.
class RollingSpeedCalculator {
  final int windowDurationMs;
  final List<_Sample> _samples = [];
  double _smoothedSpeed = 0.0;

  RollingSpeedCalculator({this.windowDurationMs = 2000});

  double record(int currentBytes) {
    final now = DateTime.now().millisecondsSinceEpoch;
    _samples.add(_Sample(now, currentBytes));

    final cutoff = now - windowDurationMs;
    while (_samples.length > 2 && _samples.first.timeMs < cutoff) {
      _samples.removeAt(0);
    }

    if (_samples.length < 2) {
      return _smoothedSpeed;
    }

    final oldest = _samples.first;
    final newest = _samples.last;
    final timeDiffSec = (newest.timeMs - oldest.timeMs) / 1000.0;
    final bytesDiff = newest.bytes - oldest.bytes;

    if (timeDiffSec > 0.05 && bytesDiff >= 0) {
      final currentSpeed = bytesDiff / timeDiffSec;
      if (_smoothedSpeed == 0.0) {
        _smoothedSpeed = currentSpeed;
      } else {
        _smoothedSpeed = (_smoothedSpeed * 0.7) + (currentSpeed * 0.3);
      }
    }

    return _smoothedSpeed;
  }

  double getSpeed() => _smoothedSpeed;

  String getFormattedSpeed() {
    if (_smoothedSpeed < 1024) {
      return '${_smoothedSpeed.toStringAsFixed(1)} B/s';
    } else if (_smoothedSpeed < 1024 * 1024) {
      return '${(_smoothedSpeed / 1024).toStringAsFixed(1)} KB/s';
    } else {
      return '${(_smoothedSpeed / (1024 * 1024)).toStringAsFixed(1)} MB/s';
    }
  }

  String estimateRemainingTime(int totalBytes, int bytesTransferred) {
    if (_smoothedSpeed <= 0) return '--';
    final remainingBytes = totalBytes - bytesTransferred;
    if (remainingBytes <= 0) return '0s';

    final seconds = (remainingBytes / _smoothedSpeed).round();
    if (seconds < 60) {
      return '${seconds}s';
    } else {
      final minutes = seconds ~/ 60;
      final remSec = seconds % 60;
      return '${minutes}m ${remSec}s';
    }
  }

  void reset() {
    _samples.clear();
    _smoothedSpeed = 0.0;
  }
}
