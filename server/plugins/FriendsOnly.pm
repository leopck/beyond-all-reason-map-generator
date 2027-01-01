package FriendsOnly;
# SPADS plugin for a room among friends. The LanServer plugin lets everyone in who finds the server; this
# one asks for the key from the join link, which the lobby sends as the password.

use warnings;
use strict;

use SpringLobbyProtocol 'marshallPasswd';
use SpadsPluginApi;

my %globalPluginParams = (friendsKey => ['notNull']);

sub getVersion { return '1.0' }
sub getRequiredSpadsVersion { return '0.13.32' }
sub getParams { return [\%globalPluginParams, {}] }
sub getDependencies { return ('LanServer') }

sub new {
  my $class = shift;
  my $lobbyServer = getPlugin('LanServer')->{lobbySrv};
  my $admit = $lobbyServer->{authenticationSvc};
  my $botName = getSpadsConf()->{lobbyLogin};
  my $key = marshallPasswd(getPluginConf()->{friendsKey});
  $lobbyServer->{authenticationSvc} = sub {
    my (undef, $userName, $password) = @_;
    return 'Please ask the owner of this server for a new join link' if $userName ne $botName && $password ne $key;
    return $admit->(@_);
  };
  slog('Only players with the friends key can log in', 3);
  return bless {lobbyServer => $lobbyServer, admit => $admit}, $class;
}

# BAR's Start and Change Map buttons ask for a vote. Friends need none to set up a game; while one runs,
# votes stay, so that nobody ends it by mistake.
sub onVoteRequest {
  my (undef, undef, undef, undef, $r_voters) = @_;
  return 1 if getSpringInterface()->getState() != 0;
  return [keys %{$r_voters}];
}

sub onUnload {
  my $self = shift;
  $self->{lobbyServer}{authenticationSvc} = $self->{admit};
}

1;
